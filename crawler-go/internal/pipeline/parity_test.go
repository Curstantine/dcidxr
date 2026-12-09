package pipeline_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/Curstantine/dcidxr/crawler-go/internal/discord"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/changelog"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/collections"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/missing"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/sharing"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
)

func distPath(rel string) string {
	return filepath.Join("..", "..", "..", "crawler", "dist", rel)
}

func requireDistFile(t *testing.T, rel string) string {
	t.Helper()
	p := distPath(rel)
	if _, err := os.Stat(p); err != nil {
		t.Skipf("skipping parity test; %s not present: %v", p, err)
	}
	return p
}

func TestCollectionsTransformParity(t *testing.T) {
	inPath := requireDistFile(t, filepath.Join("collections", "input.json"))
	expPath := requireDistFile(t, filepath.Join("collections", "transformed.json"))

	in, err := util.ReadJSONFile[model.DiscordExportPayload](inPath)
	if err != nil {
		t.Fatal(err)
	}
	exp, err := util.ReadJSONFile[model.TransformOutputPayload](expPath)
	if err != nil {
		t.Fatal(err)
	}

	got, err := collections.CollectGroups(context.Background(), in.Messages)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(exp.Groups) {
		t.Fatalf("collections group count: got %d, want %d", len(got), len(exp.Groups))
	}
	for i := range exp.Groups {
		if !reflect.DeepEqual(got[i], exp.Groups[i]) {
			t.Fatalf("collections group[%d] mismatch:\n got: %+v\nwant: %+v", i, got[i], exp.Groups[i])
		}
	}
}

func TestMissingTransformParity(t *testing.T) {
	inPath := requireDistFile(t, filepath.Join("missing", "input.json"))
	expPath := requireDistFile(t, filepath.Join("missing", "transformed.json"))

	in, err := util.ReadJSONFile[model.DiscordExportPayload](inPath)
	if err != nil {
		t.Fatal(err)
	}
	exp, err := util.ReadJSONFile[model.MissingTransformOutputPayload](expPath)
	if err != nil {
		t.Fatal(err)
	}

	guildID, channelID := discord.ResolveDiscordIDs(in, discord.DefaultChannelIDs[model.GroupMissing])
	if guildID != exp.GuildID || channelID != exp.ChannelID {
		t.Fatalf("IDs mismatch: got (%s,%s), want (%s,%s)", guildID, channelID, exp.GuildID, exp.ChannelID)
	}

	got := missing.CollectMissingDiscographies(in.Messages)
	if len(got) != len(exp.Discographies) {
		t.Fatalf("missing discographies count: got %d, want %d", len(got), len(exp.Discographies))
	}
	for i := range exp.Discographies {
		if !reflect.DeepEqual(got[i], exp.Discographies[i]) {
			gb, _ := json.MarshalIndent(got[i], "", "  ")
			eb, _ := json.MarshalIndent(exp.Discographies[i], "", "  ")
			t.Fatalf("missing discography[%d] mismatch:\n got:\n%s\nwant:\n%s", i, gb, eb)
		}
	}
}

func TestSharingTransformParity(t *testing.T) {
	for _, ch := range []model.ShareChannel{model.ShareMisc, model.ShareOST, model.ShareUpload} {
		t.Run(string(ch), func(t *testing.T) {
			inPath := requireDistFile(t, filepath.Join(string(ch), "input.json"))
			expPath := requireDistFile(t, filepath.Join(string(ch), "transformed.json"))

			in, err := util.ReadJSONFile[model.DiscordExportPayload](inPath)
			if err != nil {
				t.Fatal(err)
			}
			exp, err := util.ReadJSONFile[model.SharingTransformOutputPayload](expPath)
			if err != nil {
				t.Fatal(err)
			}

			got, err := sharing.ParseSharingMessages(context.Background(), in.Messages)
			if err != nil {
				t.Fatal(err)
			}
			if len(got) != len(exp.Releases) {
				gotIDs := make(map[string]bool)
				for _, r := range got {
					gotIDs[r.MessageID] = true
				}
				expIDs := make(map[string]bool)
				for _, r := range exp.Releases {
					expIDs[r.MessageID] = true
				}
				for id := range gotIDs {
					if !expIDs[id] {
						t.Logf("extra in got: %s", id)
					}
				}
				for id := range expIDs {
					if !gotIDs[id] {
						t.Logf("missing from got: %s", id)
					}
				}
				t.Fatalf("%s releases count: got %d, want %d", ch, len(got), len(exp.Releases))
			}
			for i := range exp.Releases {
				if !reflect.DeepEqual(got[i], exp.Releases[i]) {
					gb, _ := json.MarshalIndent(got[i], "", "  ")
					eb, _ := json.MarshalIndent(exp.Releases[i], "", "  ")
					t.Fatalf("%s release[%d] (msgId=%s) mismatch:\n got:\n%s\nwant:\n%s", ch, i, exp.Releases[i].MessageID, gb, eb)
				}
			}
		})
	}
}

func TestChangeLogTransformParity(t *testing.T) {
	inPath := requireDistFile(t, filepath.Join("change-log", "input.json"))
	expPath := requireDistFile(t, filepath.Join("change-log", "transformed.json"))

	in, err := util.ReadJSONFile[model.DiscordExportPayload](inPath)
	if err != nil {
		t.Fatal(err)
	}
	exp, err := util.ReadJSONFile[model.ChangeLogTransformOutputPayload](expPath)
	if err != nil {
		t.Fatal(err)
	}

	got, err := changelog.CollectEntries(context.Background(), in.Messages)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(exp.Entries) {
		t.Fatalf("change-log entries count: got %d, want %d", len(got), len(exp.Entries))
	}
	for i := range exp.Entries {
		if !reflect.DeepEqual(got[i], exp.Entries[i]) {
			t.Fatalf("change-log entry[%d] (msgId=%s) mismatch:\n got: %+v\nwant: %+v", i, exp.Entries[i].MessageID, got[i], exp.Entries[i])
		}
	}
}
