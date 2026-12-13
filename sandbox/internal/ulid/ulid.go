// Package ulid makes ULIDs: 26 characters of Crockford's base32, a 48-bit
// millisecond timestamp then 80 random bits, so they sort by when they were
// made.
package ulid

import (
	"crypto/rand"
	"errors"
	"time"
)

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// New returns a ULID for now.
func New() string {
	return At(time.Now())
}

// At returns a ULID for t.
func At(t time.Time) string {
	var data [16]byte
	ms := uint64(t.UnixMilli())
	for i := 5; i >= 0; i-- {
		data[i] = byte(ms)
		ms >>= 8
	}
	rand.Read(data[6:])

	return encode(data)
}

// encode writes 128 bits as 26 base32 characters, the first holding the
// top 3 bits.
func encode(data [16]byte) string {
	out := make([]byte, 26)
	// Read the bits from the end, 5 at a time.
	var acc uint64
	bits := 0
	pos := 25
	for i := 15; i >= 0; i-- {
		acc |= uint64(data[i]) << bits
		bits += 8
		for bits >= 5 && pos >= 0 {
			out[pos] = alphabet[acc&31]
			acc >>= 5
			bits -= 5
			pos--
		}
	}
	if pos == 0 {
		out[0] = alphabet[acc&31]
	}

	return string(out)
}

// Time is when a ULID was made.
func Time(id string) (time.Time, error) {
	if len(id) != 26 {
		return time.Time{}, errors.New("a ULID has 26 characters")
	}
	var ms uint64
	for i := 0; i < 10; i++ {
		v := indexOf(id[i])
		if v < 0 {
			return time.Time{}, errors.New("a ULID is Crockford base32")
		}
		ms = ms<<5 | uint64(v)
	}

	return time.UnixMilli(int64(ms)), nil
}

// Valid says whether id is a ULID.
func Valid(id string) bool {
	if len(id) != 26 || indexOf(id[0]) > 7 {
		return false
	}
	for i := 0; i < len(id); i++ {
		if indexOf(id[i]) < 0 {
			return false
		}
	}

	return true
}

func indexOf(c byte) int {
	for i := 0; i < len(alphabet); i++ {
		if alphabet[i] == c {
			return i
		}
	}

	return -1
}
