package ulid

import (
	"sort"
	"testing"
	"time"
)

func TestAULIDIs26CrockfordCharactersAndCarriesItsTime(t *testing.T) {
	at := time.Date(2026, 12, 13, 10, 30, 0, 123000000, time.UTC)
	id := At(at)
	if len(id) != 26 || !Valid(id) {
		t.Fatalf("id = %q", id)
	}
	got, err := Time(id)
	if err != nil || !got.Equal(at) {
		t.Errorf("Time = %v, %v; want %v", got, err, at)
	}
}

func TestULIDsSortByTimeAndDontRepeat(t *testing.T) {
	base := time.Now()
	var ids []string
	seen := map[string]bool{}
	for i := range 200 {
		id := At(base.Add(time.Duration(i) * time.Millisecond))
		if seen[id] {
			t.Fatalf("%s twice", id)
		}
		seen[id] = true
		ids = append(ids, id)
	}
	if !sort.StringsAreSorted(ids) {
		t.Error("ULIDs made later don't sort later")
	}
}

func TestAKnownTimestampEncodes(t *testing.T) {
	// The spec's example: 1469918176385 ms is 01ARYZ6S41.
	id := At(time.UnixMilli(1469918176385))
	if id[:10] != "01ARYZ6S41" {
		t.Errorf("timestamp part = %s", id[:10])
	}
	if Valid("8ZZZZZZZZZZZZZZZZZZZZZZZZZ") || Valid("01ARYZ6S41TSV4RRFFQ69G5FAU") || Valid("short") {
		t.Error("Valid took an invalid ULID")
	}
}
