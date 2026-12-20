package syncpending

import "testing"

func TestValidateScope(t *testing.T) {
	cases := []struct {
		entity  string
		id      int32
		want    string
		wantErr bool
	}{
		{entity: "", id: 0, want: "all"},
		{entity: "all", id: 0, want: "all"},
		{entity: "  COLLECTIONS ", id: 42, want: "collections"},
		{entity: "missing", id: 7, want: "missing"},
		{entity: "change-log", id: 9, want: "change-log"},
		{entity: "sharing", id: 12, want: "sharing"},
		{entity: "misc", id: 1, want: "misc"},
		{entity: "ost", id: 2, want: "ost"},
		{entity: "upload", id: 3, want: "upload"},
		{entity: "requests", id: 4, want: "requests"},
		{entity: "all", id: 5, wantErr: true},
		{entity: "", id: 5, wantErr: true},
		{entity: "collections", id: -1, wantErr: true},
		{entity: "bogus", id: 0, wantErr: true},
	}

	for _, tc := range cases {
		got, err := ValidateScope(tc.entity, tc.id)
		if tc.wantErr {
			if err == nil {
				t.Errorf("ValidateScope(%q, %d) = %q, want error", tc.entity, tc.id, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("ValidateScope(%q, %d) unexpected error: %v", tc.entity, tc.id, err)
			continue
		}
		if got != tc.want {
			t.Errorf("ValidateScope(%q, %d) = %q, want %q", tc.entity, tc.id, got, tc.want)
		}
	}
}
