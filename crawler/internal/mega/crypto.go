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

var (
	base64URLReplacer = strings.NewReplacer("+", "-", "/", "_")
	zeroIV            [aes.BlockSize]byte
)

// DecodeBase64 decodes URL-safe base64 (with or without padding).
func DecodeBase64(s string) ([]byte, error) {
	s = strings.TrimRight(s, "=")
	s = base64URLReplacer.Replace(s)
	return base64.RawURLEncoding.DecodeString(s)
}

func unmergeKeyMac(key []byte) ([]byte, error) {
	if len(key) < 16 {
		return nil, errors.New("mega: key shorter than 16 bytes")
	}
	if len(key) < 32 {
		return bytes.Clone(key[:16]), nil
	}
	out := make([]byte, 16)
	for i := range 16 {
		out[i] = key[i] ^ key[16+i]
	}
	return out, nil
}

func decryptECBBlock(block cipher.Block, data []byte) error {
	if len(data)%aes.BlockSize != 0 {
		return errors.New("mega: invalid ECB block/key size")
	}
	for i := 0; i < len(data); i += aes.BlockSize {
		block.Decrypt(data[i:i+aes.BlockSize], data[i:i+aes.BlockSize])
	}
	return nil
}

func decryptECB(aesKey, data []byte) error {
	if len(aesKey) != 16 || len(data)%aes.BlockSize != 0 {
		return errors.New("mega: invalid ECB block/key size")
	}
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return err
	}
	return decryptECBBlock(block, data)
}

func decryptCBC(aesKey, data []byte) error {
	if len(aesKey) != 16 || len(data) == 0 || len(data)%aes.BlockSize != 0 {
		return errors.New("mega: invalid CBC block/key size")
	}
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		return err
	}
	cipher.NewCBCDecrypter(block, zeroIV[:]).CryptBlocks(data, data)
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
