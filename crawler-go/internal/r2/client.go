package r2

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type r2Settings struct {
	Endpoint        string
	AccessKeyID     string
	SecretAccessKey string
	Bucket          string
	Missing         []string
}

func resolveR2Config() r2Settings {
	endpoint := config.GetEnvTrimmed("R2_ENDPOINT")
	if endpoint == "" {
		if accountID := config.GetEnvTrimmed("R2_ACCOUNT_ID"); accountID != "" {
			endpoint = fmt.Sprintf("https://%s.r2.cloudflarestorage.com", accountID)
		}
	}
	accessKeyID := config.GetEnvTrimmed("R2_ACCESS_KEY_ID")
	secretAccessKey := config.GetEnvTrimmed("R2_SECRET_ACCESS_KEY")
	bucket := config.GetEnvTrimmed("R2_BUCKET_NAME")

	var missing []string
	if endpoint == "" {
		missing = append(missing, "R2_ACCOUNT_ID (or R2_ENDPOINT)")
	}
	if accessKeyID == "" {
		missing = append(missing, "R2_ACCESS_KEY_ID")
	}
	if secretAccessKey == "" {
		missing = append(missing, "R2_SECRET_ACCESS_KEY")
	}
	if bucket == "" {
		missing = append(missing, "R2_BUCKET_NAME")
	}

	return r2Settings{
		Endpoint:        endpoint,
		AccessKeyID:     accessKeyID,
		SecretAccessKey: secretAccessKey,
		Bucket:          bucket,
		Missing:         missing,
	}
}

func HasConfig() bool {
	return len(resolveR2Config().Missing) == 0
}

func BuildImageKey(channel model.ShareChannel, messageID, attachmentID string) string {
	return fmt.Sprintf("%s/%s/%s.webp", channel, messageID, attachmentID)
}

type Client struct {
	s3     *s3.Client
	Bucket string
}

func NewClient(ctx context.Context) (*Client, error) {
	cfg := resolveR2Config()
	if len(cfg.Missing) > 0 {
		return nil, fmt.Errorf("missing required R2 environment variables: %s", strings.Join(cfg.Missing, ", "))
	}

	httpClient := &http.Client{
		Timeout: 60 * time.Second,
		Transport: &http.Transport{
			MaxIdleConns:        128,
			MaxIdleConnsPerHost: 64,
			IdleConnTimeout:     90 * time.Second,
			ForceAttemptHTTP2:   true,
		},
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
		o.BaseEndpoint = aws.String(cfg.Endpoint)
	})

	return &Client{s3: client, Bucket: cfg.Bucket}, nil
}

func (c *Client) ListKeysByPrefix(ctx context.Context, prefix string) (map[string]struct{}, error) {
	keys := make(map[string]struct{})
	var token *string

	for {
		resp, err := c.s3.ListObjectsV2(ctx, &s3.ListObjectsV2Input{
			Bucket:            aws.String(c.Bucket),
			Prefix:            aws.String(prefix),
			ContinuationToken: token,
		})
		if err != nil {
			return nil, err
		}
		for _, item := range resp.Contents {
			if item.Key != nil {
				keys[*item.Key] = struct{}{}
			}
		}
		if !aws.ToBool(resp.IsTruncated) || resp.NextContinuationToken == nil {
			break
		}
		token = resp.NextContinuationToken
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
