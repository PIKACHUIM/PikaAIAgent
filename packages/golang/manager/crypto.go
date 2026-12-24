package manager

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
)

type SessionCipher struct{ gcm cipher.AEAD }

func NewHandshake() (*ecdh.PrivateKey, string, error) {
	private, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, "", err
	}
	return private, base64.RawURLEncoding.EncodeToString(private.PublicKey().Bytes()), nil
}

func DeriveSession(private *ecdh.PrivateKey, peerPublic string) (*SessionCipher, error) {
	if private == nil || peerPublic == "" {
		return nil, errors.New("invalid_handshake")
	}
	bytes, err := base64.RawURLEncoding.DecodeString(peerPublic)
	if err != nil {
		return nil, errors.New("invalid_peer_key")
	}
	peer, err := ecdh.X25519().NewPublicKey(bytes)
	if err != nil {
		return nil, errors.New("invalid_peer_key")
	}
	shared, err := private.ECDH(peer)
	if err != nil {
		return nil, errors.New("handshake_failed")
	}
	key := sha256.Sum256(append([]byte("sahayi-manager.v1\x00"), shared...))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &SessionCipher{gcm: gcm}, nil
}

func (c *SessionCipher) Encrypt(plain []byte) (string, string, error) {
	if c == nil || c.gcm == nil {
		return "", "", errors.New("cipher_unavailable")
	}
	nonce := make([]byte, c.gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", "", err
	}
	sealed := c.gcm.Seal(nil, nonce, plain, nil)
	return base64.RawURLEncoding.EncodeToString(nonce), base64.RawURLEncoding.EncodeToString(sealed), nil
}

func (c *SessionCipher) Decrypt(nonceText, sealedText string) ([]byte, error) {
	if c == nil || c.gcm == nil {
		return nil, errors.New("cipher_unavailable")
	}
	nonce, err := base64.RawURLEncoding.DecodeString(nonceText)
	if err != nil || len(nonce) != c.gcm.NonceSize() {
		return nil, errors.New("invalid_nonce")
	}
	sealed, err := base64.RawURLEncoding.DecodeString(sealedText)
	if err != nil {
		return nil, errors.New("invalid_ciphertext")
	}
	plain, err := c.gcm.Open(nil, nonce, sealed, nil)
	if err != nil {
		return nil, errors.New("invalid_ciphertext")
	}
	return plain, nil
}
