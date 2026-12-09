package mega

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
)

// DecodeBase64 decodes URL-safe base64 (with or without padding).
func DecodeBase64(s string) ([]byte, error) {
	s = strings.TrimRight(s, "=")
	s = strings.NewReplacer("+", "-", "/", "_").Replace(s)
	return base64.RawURLEncoding.DecodeString(s)
}

func unmergeKeyMac(key []byte) ([]byte, error) {
	if len(key) < 16 {
		return nil, errors.New("key shorter than 16 bytes")
	}
	if len(key) == 16 {
		out := make([]byte, 16)
		copy(out, key)
		return out, nil
	}
	if len(key) < 32 {
		out := make([]byte, 16)
		copy(out, key[:16])
		return out, nil
	}
	out := make([]byte, 16)
	for i := range 16 {
		out[i] = key[i] ^ key[16+i]
	}
	return out, nil
}

func decryptECB(aesKey, data []byte) error {
	if len(aesKey) != 16 || len(data)%aes.BlockSize != 0 {
		return errors.New("invalid ECB block/key size")
	}
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return err
	}
	for i := 0; i < len(data); i += aes.BlockSize {
		block.Decrypt(data[i:i+aes.BlockSize], data[i:i+aes.BlockSize])
	}
	return nil
}

func decryptCBC(aesKey, data []byte) error {
	if len(aesKey) != 16 || len(data) == 0 || len(data)%aes.BlockSize != 0 {
		return errors.New("invalid CBC block/key size")
	}
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return err
	}
	iv := make([]byte, aes.BlockSize)
	cipher.NewCBCDecrypter(block, iv).CryptBlocks(data, data)
	return nil
}

type nodeAttributes struct {
	Name string `json:"n"`
}

func unpackAttributes(data []byte) (string, bool) {
	if idx := bytes.IndexByte(data, 0); idx >= 0 {
		data = data[:idx]
	}
	if !bytes.HasPrefix(data, []byte(`MEGA{"`)) {
		return "", false
	}
	var attrs nodeAttributes
	if err := json.Unmarshal(data[4:], &attrs); err != nil {
		return "", false
	}
	return attrs.Name, true
}
