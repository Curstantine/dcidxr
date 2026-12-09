package r2

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

func BuildImageKey(channel model.ShareChannel, messageID, attachmentID string) string {
	return fmt.Sprintf("%s/%s/%s.webp", channel, messageID, attachmentID)
}

type Client struct {
	s3     *s3.Client
	Bucket string
}

func NewClient(ctx context.Context, cfg config.R2Config) (*Client, error) {
	if missing := cfg.MissingVars(); len(missing) > 0 {
		return nil, fmt.Errorf("r2: missing required environment variables: %s", strings.Join(missing, ", "))
	}

	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = 128
	transport.MaxIdleConnsPerHost = 64
	transport.IdleConnTimeout = 90 * time.Second
	transport.ForceAttemptHTTP2 = true

	httpClient := &http.Client{
		Timeout:   60 * time.Second,
		Transport: transport,
	}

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
