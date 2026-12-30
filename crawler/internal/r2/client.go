package r2

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

const CoversPrefix = "covers/"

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
