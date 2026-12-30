package collections

import (
	"context"
	"errors"
	"io"
	"net"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
)

func TestIsRetryableMegaLoadError(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{"hashcash", mega.ErrHashcash, false},
		{"canceled", context.Canceled, false},
		{"eagain", &mega.APIError{Code: -3}, false},
		{"etempunavail", &mega.APIError{Code: -18}, true},
		{"enoent", &mega.APIError{Code: -9}, false},
		{"http 502", &mega.HTTPError{StatusCode: 502}, true},
		{"eof", io.EOF, true},
		{"net error", &net.OpError{Op: "read", Err: errors.New("reset")}, true},
	}

	for _, tc := range cases {
		if got := isRetryableMegaLoadError(tc.err); got != tc.want {
			t.Errorf("%s: isRetryableMegaLoadError = %v, want %v", tc.name, got, tc.want)
		}
	}
}
