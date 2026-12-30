package r2

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

const (
	CoversPrefix         = "covers/"
	maxGetObjectBytes    = 50 << 20
	deleteObjectsMaxBatch = 1000
)

var contentAddressedKeyRe = regexp.MustCompile(`^covers/[0-9a-f]{2}/[0-9a-f]{64}\.webp$`)

func BuildImageKey(channel model.ShareChannel, messageID, attachmentID string) string {
	return fmt.Sprintf("%s/%s/%s.webp", channel, messageID, attachmentID)
}

func HashBytesSHA256(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func BuildContentAddressedKey(sha256Hex string) string {
	h := strings.ToLower(strings.TrimSpace(sha256Hex))
	if len(h) < 2 {
		return fmt.Sprintf("%s00/%s.webp", CoversPrefix, h)
	}
	return fmt.Sprintf("%s%s/%s.webp", CoversPrefix, h[:2], h)
}

func IsContentAddressedKey(key string) bool {
	return contentAddressedKeyRe.MatchString(key)
}

type Client struct {
	s3     *s3.Client
	Bucket string
}

func NewClient(ctx context.Context, cfg config.R2Config) (*Client, error) {
	if missing := cfg.MissingVars(); len(missing) > 0 {
		return nil, fmt.Errorf("r2: missing required environment variables: %s", strings.Join(missing, ", "))
	}

	httpClient := work.NewHTTPClient(60*time.Second, 128, 64)

	awsCfg, err := awsconfig.LoadDefaultConfig(
		ctx,
		awsconfig.WithRegion("auto"),
		awsconfig.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(cfg.AccessKeyID, cfg.SecretAccessKey, "")),
		awsconfig.WithHTTPClient(httpClient),
	)
	if err != nil {
		return nil, err
	}

	client := s3.NewFromConfig(awsCfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(cfg.Endpoint())
	})

	return &Client{s3: client, Bucket: cfg.Bucket}, nil
}

func (c *Client) ListKeysByPrefix(ctx context.Context, prefix string) (map[string]struct{}, error) {
	keys := make(map[string]struct{})
	paginator := s3.NewListObjectsV2Paginator(c.s3, &s3.ListObjectsV2Input{
		Bucket: aws.String(c.Bucket),
		Prefix: aws.String(prefix),
	})

	for paginator.HasMorePages() {
		page, err := paginator.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, item := range page.Contents {
			if item.Key != nil {
				keys[*item.Key] = struct{}{}
			}
		}
	}

	return keys, nil
}

func isS3NotFound(err error) bool {
	if err == nil {
		return false
	}
	if _, ok := errors.AsType[*s3types.NotFound](err); ok {
		return true
	}
	if _, ok := errors.AsType[*s3types.NoSuchKey](err); ok {
		return true
	}
	if apiErr, ok := errors.AsType[smithy.APIError](err); ok {
		switch apiErr.ErrorCode() {
		case "NotFound", "NoSuchKey":
			return true
		}
	}
	if respErr, ok := errors.AsType[interface {
		error
		HTTPStatusCode() int
	}](err); ok {
		return respErr.HTTPStatusCode() == http.StatusNotFound
	}
	return false
}

func (c *Client) HeadObjectExists(ctx context.Context, key string) (bool, error) {
	_, err := c.s3.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(c.Bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		if isS3NotFound(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

var ErrObjectNotFound = errors.New("r2: object not found")

func (c *Client) GetObject(ctx context.Context, key string) ([]byte, string, error) {
	out, err := c.s3.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(c.Bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		if isS3NotFound(err) {
			return nil, "", fmt.Errorf("%w: %s", ErrObjectNotFound, key)
		}
		return nil, "", err
	}
	defer out.Body.Close()

	data, err := io.ReadAll(io.LimitReader(out.Body, maxGetObjectBytes+1))
	if err != nil {
		return nil, "", err
	}
	if int64(len(data)) > maxGetObjectBytes {
		return nil, "", fmt.Errorf("r2: object %q exceeds %d byte limit", key, maxGetObjectBytes)
	}
	ct := ""
	if out.ContentType != nil {
		ct = *out.ContentType
	}
	return data, ct, nil
}

func (c *Client) UploadObject(ctx context.Context, key string, body []byte, contentType string) error {
	_, err := c.s3.PutObject(ctx, &s3.PutObjectInput{
		Bucket:       aws.String(c.Bucket),
		Key:          aws.String(key),
		Body:         bytes.NewReader(body),
		ContentType:  aws.String(contentType),
		CacheControl: aws.String("public, max-age=31536000, immutable"),
	})
	return err
}

func (c *Client) DeleteObjects(ctx context.Context, keys []string) error {
	unique := work.DedupeByKey(keys, func(k string) string { return k })
	for chunk := range slices.Chunk(unique, deleteObjectsMaxBatch) {
		objs := make([]s3types.ObjectIdentifier, 0, len(chunk))
		for _, k := range chunk {
			if k == "" {
				continue
			}
			objs = append(objs, s3types.ObjectIdentifier{Key: aws.String(k)})
		}
		if len(objs) == 0 {
			continue
		}
		out, err := c.s3.DeleteObjects(ctx, &s3.DeleteObjectsInput{
			Bucket: aws.String(c.Bucket),
			Delete: &s3types.Delete{
				Objects: objs,
				Quiet:   aws.Bool(true),
			},
		})
		if err != nil {
			return err
		}
		if len(out.Errors) > 0 {
			first := out.Errors[0]
			var key, msg string
			if first.Key != nil {
				key = *first.Key
			}
			if first.Message != nil {
				msg = *first.Message
			}
			return fmt.Errorf("r2: delete %d object(s) failed (first: %s: %s)", len(out.Errors), key, msg)
		}
	}
	return nil
}
