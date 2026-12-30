package mega

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestParseURL(t *testing.T) {
	cases := []struct {
		url    string
		id     string
		key    string
		dir    bool
		loaded string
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

	invalid := []string{
		"https://example.com/folder/abc#key",
		"https://mega.nz/folder/abc",
		"https://mega.nz/#X!id!key",
		"https://mega.nz/#!!key",
		"https://mega.nz/#!id!",
		"https://mega.nz/#F!!key",
		"https://mega.nz/#F!id!",
	}
	for _, raw := range invalid {
		if _, err := ParseURL(raw); err == nil {
			t.Errorf("expected ParseURL(%q) to fail", raw)
		}
	}
}

func TestDecryptNodeAttributesAndUnmerge(t *testing.T) {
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

	// 32-byte key XORs first and second halves.
	k32 := make([]byte, 32)
	copy(k32[:16], bytes.Repeat([]byte{0xAA}, 16))
	copy(k32[16:], bytes.Repeat([]byte{0x55}, 16))
	unmerged, err := unmergeKeyMac(k32)
	if err != nil {
		t.Fatalf("unmergeKeyMac error: %v", err)
	}
	if !bytes.Equal(unmerged, bytes.Repeat([]byte{0xFF}, 16)) {
		t.Errorf("unmergeKeyMac(32) = %x", unmerged)
	}
}

func encryptTestAttrs(t *testing.T, aesKey []byte, name string) string {
	t.Helper()
	plain := make([]byte, 32)
	copy(plain, `MEGA{"n":"`+name+`"}`)
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		t.Fatal(err)
	}
	iv := make([]byte, aes.BlockSize)
	enc := make([]byte, len(plain))
	cipher.NewCBCEncrypter(block, iv).CryptBlocks(enc, plain)
	return base64.RawURLEncoding.EncodeToString(enc)
}

func encryptECBTest(t *testing.T, aesKey, plain []byte) string {
	t.Helper()
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		t.Fatal(err)
	}
	enc := make([]byte, len(plain))
	for i := 0; i < len(plain); i += aes.BlockSize {
		block.Encrypt(enc[i:i+aes.BlockSize], plain[i:i+aes.BlockSize])
	}
	return base64.RawURLEncoding.EncodeToString(enc)
}

func TestCheckPublicLink(t *testing.T) {
	fileKey := []byte("0123456789abcdef")
	fileKeyB64 := base64.RawURLEncoding.EncodeToString(fileKey)
	wrongKeyB64 := base64.RawURLEncoding.EncodeToString([]byte("fedcba9876543210"))
	fileAT := encryptTestAttrs(t, fileKey, "Track.flac")

	folderKey := []byte("foldersecretkey1")
	folderKeyB64 := base64.RawURLEncoding.EncodeToString(folderKey)
	nodeKey := []byte("nodekey123456789")
	encNodeKey := encryptECBTest(t, folderKey, nodeKey)
	rootAT := encryptTestAttrs(t, nodeKey, "Album Folder")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var reqs []map[string]any
		if err := json.NewDecoder(r.Body).Decode(&reqs); err != nil || len(reqs) == 0 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch reqs[0]["a"] {
		case "g":
			switch reqs[0]["p"] {
			case "aliveFile":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{"s": 1024, "at": fileAT}})
			case "missingFile":
				_ = json.NewEncoder(w).Encode([]any{-9})
			case "hashcashFile":
				w.Header().Set("X-Hashcash", "1:1:deadbeef")
				w.WriteHeader(http.StatusPaymentRequired)
			}
		case "f":
			switch r.URL.Query().Get("n") {
			case "aliveFolder":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{
					"f": []map[string]any{
						{"h": "rootH", "p": "", "t": 1, "a": rootAT, "k": "rootH:" + encNodeKey},
						{"h": "child1", "p": "rootH", "t": 0, "s": 512, "a": "ignored", "k": ""},
					},
				}})
				return
			case "nestedFolder":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{
					"f": []map[string]any{
						{"h": "rootH", "p": "", "t": 1, "a": rootAT, "k": "rootH:" + encNodeKey},
						{"h": "sub1", "p": "rootH", "t": 1, "a": "ignored", "k": ""},
						{"h": "subEmpty", "p": "rootH", "t": 1, "a": "ignored", "k": ""},
						{"h": "deepFile", "p": "sub1", "t": 0, "s": 256, "a": "ignored", "k": ""},
					},
				}})
				return
			case "emptyFolder":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{
					"f": []map[string]any{
						{"h": "rootH", "p": "", "t": 1, "a": rootAT, "k": "rootH:" + encNodeKey},
					},
				}})
				return
			case "emptySubfolders":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{
					"f": []map[string]any{
						{"h": "rootH", "p": "", "t": 1, "a": rootAT, "k": "rootH:" + encNodeKey},
						{"h": "sub1", "p": "rootH", "t": 1, "a": "ignored", "k": ""},
						{"h": "sub2", "p": "sub1", "t": 1, "a": "ignored", "k": ""},
					},
				}})
				return
			}
			_ = json.NewEncoder(w).Encode([]any{-9})
		}
	}))
	defer srv.Close()

	client := NewClientWithGateway(srv.Client(), srv.URL)

	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/file/aliveFile#"+fileKeyB64); err != nil {
		t.Errorf("alive file CheckPublicLink error: %v", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/file/aliveFile#"+wrongKeyB64); !errors.Is(err, ErrBadKey) {
		t.Errorf("wrong key err = %v, want ErrBadKey", err)
	}
	err := client.CheckPublicLink(t.Context(), "https://mega.nz/file/missingFile#"+fileKeyB64)
	if apiErr, ok := errors.AsType[*APIError](err); !ok || apiErr.Code != -9 {
		t.Errorf("missing file err = %v, want APIError -9", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/file/hashcashFile#"+fileKeyB64); !errors.Is(err, ErrHashcash) {
		t.Errorf("hashcash err = %v, want ErrHashcash", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/folder/aliveFolder#"+folderKeyB64); err != nil {
		t.Errorf("alive folder CheckPublicLink error: %v", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/folder/aliveFolder#"+folderKeyB64+"/file/child1"); err != nil {
		t.Errorf("alive folder child CheckPublicLink error: %v", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/folder/aliveFolder#"+folderKeyB64+"/file/missingChild"); !errors.Is(err, ErrNodeNotFound) {
		t.Errorf("missing child err = %v, want ErrNodeNotFound", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/folder/nestedFolder#"+folderKeyB64); err != nil {
		t.Errorf("nested folder CheckPublicLink error: %v", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/#F!nestedFolder!"+folderKeyB64+"!sub1"); err != nil {
		t.Errorf("non-empty subfolder CheckPublicLink error: %v", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/#F!nestedFolder!"+folderKeyB64+"!subEmpty"); !errors.Is(err, ErrEmptyFolder) {
		t.Errorf("empty subfolder err = %v, want ErrEmptyFolder", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/folder/emptyFolder#"+folderKeyB64); !errors.Is(err, ErrEmptyFolder) {
		t.Errorf("empty folder err = %v, want ErrEmptyFolder", err)
	}
	if err := client.CheckPublicLink(t.Context(), "https://mega.nz/folder/emptySubfolders#"+folderKeyB64); !errors.Is(err, ErrEmptyFolder) {
		t.Errorf("folder with only empty subfolders err = %v, want ErrEmptyFolder", err)
	}
}

func TestLoadPublicNodeErrBadKeyAndChildren(t *testing.T) {
	fileKey := []byte("0123456789abcdef")
	fileKeyB64 := base64.RawURLEncoding.EncodeToString(fileKey)
	wrongKeyB64 := base64.RawURLEncoding.EncodeToString([]byte("fedcba9876543210"))
	fileAT := encryptTestAttrs(t, fileKey, "Track.flac")

	folderKey := []byte("foldersecretkey1")
	folderKeyB64 := base64.RawURLEncoding.EncodeToString(folderKey)
	nodeKey := []byte("nodekey123456789")
	encNodeKey := encryptECBTest(t, folderKey, nodeKey)
	rootAT := encryptTestAttrs(t, nodeKey, "Album Folder")
	childKey := []byte("childkey12345678")
	encChildKey := encryptECBTest(t, folderKey, childKey)
	childAT := encryptTestAttrs(t, childKey, "01.flac")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var reqs []map[string]any
		_ = json.NewDecoder(r.Body).Decode(&reqs)
		switch reqs[0]["a"] {
		case "g":
			_ = json.NewEncoder(w).Encode([]any{map[string]any{"s": 1024, "at": fileAT}})
		case "f":
			_ = json.NewEncoder(w).Encode([]any{map[string]any{
				"f": []map[string]any{
					{"h": "rootH", "p": "", "t": 1, "a": rootAT, "k": "rootH:" + encNodeKey},
					{"h": "child1", "p": "rootH", "t": 0, "s": 512, "a": childAT, "k": "rootH:" + encChildKey},
					{"h": "badChild", "p": "rootH", "t": 0, "s": 10, "a": "notvalid", "k": "rootH:badkey"},
				},
			}})
		}
	}))
	defer srv.Close()

	client := NewClientWithGateway(srv.Client(), srv.URL)

	node, err := client.LoadPublicNode(t.Context(), "https://mega.nz/folder/aliveFolder#"+folderKeyB64)
	if err != nil {
		t.Fatalf("LoadPublicNode folder error: %v", err)
	}
	if node.Name != "Album Folder" || len(node.Children) != 2 {
		t.Fatalf("unexpected root node: %+v (children=%d)", node, len(node.Children))
	}
	if node.Children[0].Name != "01.flac" {
		t.Errorf("child[0].Name = %q, want 01.flac", node.Children[0].Name)
	}
	if !bytes.Equal(node.Children[0].Key, childKey) {
		t.Errorf("child[0].Key = %x, want %x", node.Children[0].Key, childKey)
	}

	if _, err := client.LoadPublicNode(t.Context(), "https://mega.nz/file/aliveFile#"+wrongKeyB64); !errors.Is(err, ErrBadKey) {
		t.Errorf("wrong file key err = %v, want ErrBadKey", err)
	}
	if _, err := client.LoadPublicNode(t.Context(), "https://mega.nz/folder/aliveFolder#"+wrongKeyB64); !errors.Is(err, ErrBadKey) {
		t.Errorf("wrong folder key err = %v, want ErrBadKey", err)
	}
	shortKeyB64 := base64.RawURLEncoding.EncodeToString([]byte("short"))
	if _, err := client.LoadPublicNode(t.Context(), "https://mega.nz/folder/aliveFolder#"+shortKeyB64); !errors.Is(err, ErrBadKey) {
		t.Errorf("short folder key err = %v, want ErrBadKey", err)
	}
	if _, err := client.LoadPublicNode(t.Context(), "https://mega.nz/file/aliveFile#a"); !errors.Is(err, ErrBadKey) {
		t.Errorf("bad base64 key err = %v, want ErrBadKey", err)
	}
	if _, err := client.LoadPublicNode(t.Context(), "https://mega.nz/file/aliveFile#"+fileKeyB64); err != nil {
		t.Errorf("valid file LoadPublicNode err = %v", err)
	}
}

func TestAPIRequestOversizedResponseRejected(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		chunk := bytes.Repeat([]byte(" "), 64<<10)
		for written := 0; written <= maxRespBytes; written += len(chunk) {
			if _, err := w.Write(chunk); err != nil {
				return
			}
		}
	}))
	defer srv.Close()

	client := NewClientWithGateway(srv.Client(), srv.URL)
	if _, err := client.apiRequest(t.Context(), fileRequest{Action: "g", Public: "big"}, nil); err == nil {
		t.Fatal("expected oversized MEGA response to return an error")
	}
}

func TestDownloadFolderFile(t *testing.T) {
	// 32-byte MEGA file key: first 16 XOR second 16 = AES-128 key; bytes 16..24 = CTR nonce.
	rawKey := []byte("0123456789abcdefNONCE123MAC12345")
	aesKey, err := unmergeKeyMac(rawKey)
	if err != nil {
		t.Fatal(err)
	}
	plaintext := []byte("fake-cover-image-bytes-for-ctr-round-trip-1234567890")
	block, err := aes.NewCipher(aesKey)
	if err != nil {
		t.Fatal(err)
	}
	var iv [aes.BlockSize]byte
	copy(iv[:8], rawKey[16:24])
	ciphertext := make([]byte, len(plaintext))
	cipher.NewCTR(block, iv[:]).XORKeyStream(ciphertext, plaintext)

	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cs":
			var reqs []map[string]any
			_ = json.NewDecoder(r.Body).Decode(&reqs)
			handle, _ := reqs[0]["n"].(string)
			switch handle {
			case "ok":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{"s": len(ciphertext), "g": srvURL + "/dl/ok"}})
			case "quota":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{"s": len(ciphertext), "g": srvURL + "/dl/quota"}})
			case "apiQuota":
				_ = json.NewEncoder(w).Encode([]any{-17})
			case "big":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{"s": 1000, "g": srvURL + "/dl/ok"}})
			}
		case "/dl/ok":
			_, _ = w.Write(ciphertext)
		case "/dl/quota":
			w.WriteHeader(509)
		}
	}))
	srvURL = srv.URL
	defer srv.Close()

	client := NewClientWithGateway(srv.Client(), srv.URL)

	got, err := client.DownloadFolderFile(t.Context(), "FOLDER1", "ok", rawKey, 1024)
	if err != nil {
		t.Fatalf("DownloadFolderFile failed: %v", err)
	}
	if !bytes.Equal(got, plaintext) {
		t.Fatalf("got %q, want %q", got, plaintext)
	}

	if _, err := client.DownloadFolderFile(t.Context(), "FOLDER1", "quota", rawKey, 1024); !errors.Is(err, ErrBandwidthQuota) {
		t.Errorf("HTTP 509 err = %v, want ErrBandwidthQuota", err)
	}
	if _, err := client.DownloadFolderFile(t.Context(), "FOLDER1", "apiQuota", rawKey, 1024); !errors.Is(err, ErrBandwidthQuota) {
		t.Errorf("API -17 err = %v, want ErrBandwidthQuota", err)
	}
	if _, err := client.DownloadFolderFile(t.Context(), "FOLDER1", "big", rawKey, 500); err == nil {
		t.Error("expected oversized file rejection")
	}
}
