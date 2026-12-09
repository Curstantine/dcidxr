package mega

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"testing"
)

func TestParseURL(t *testing.T) {
	cases := []struct {
		url      string
		id       string
		key      string
		dir      bool
		loaded   string
	}{
		{"https://mega.nz/folder/abcd1234#efgh5678", "abcd1234", "efgh5678", true, ""},
		{"https://mega.nz/folder/abcd1234#efgh5678/file/xyz999", "abcd1234", "efgh5678", true, "xyz999"},
		{"https://mega.nz/file/file123#key456", "file123", "key456", false, ""},
		{"https://mega.nz/#F!olddir!oldkey", "olddir", "oldkey", true, ""},
		{"https://mega.nz/#!oldfile!oldkey", "oldfile", "oldkey", false, ""},
	}
	for _, tc := range cases {
		got, err := ParseURL(tc.url)
		if err != nil {
			t.Fatalf("ParseURL(%q) error: %v", tc.url, err)
		}
		if got.DownloadID != tc.id || got.Key != tc.key || got.Directory != tc.dir || got.LoadedFile != tc.loaded {
			t.Errorf("ParseURL(%q) = %+v, want id=%s key=%s dir=%v loaded=%s", tc.url, got, tc.id, tc.key, tc.dir, tc.loaded)
		}
	}
}

func TestDecryptNodeAttributes(t *testing.T) {
	key := []byte("0123456789abcdef") // 16-byte folder key
	plain := make([]byte, 32)
	copy(plain, `MEGA{"n":"Test Album"}`)

	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	iv := make([]byte, aes.BlockSize)
	enc := make([]byte, len(plain))
	cipher.NewCBCEncrypter(block, iv).CryptBlocks(enc, plain)

	attrB64 := base64.RawURLEncoding.EncodeToString(enc)
	name, ok := decryptNodeAttributes(key, attrB64)
	if !ok || name != "Test Album" {
		t.Fatalf("decryptNodeAttributes = (%q, %v), want (\"Test Album\", true)", name, ok)
	}
}
