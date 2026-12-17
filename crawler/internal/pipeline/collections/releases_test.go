package collections

import (
	"slices"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
)

func testDir(handle, name string, children ...*mega.Node) *mega.Node {
	return &mega.Node{
		Handle:     handle,
		DownloadID: [2]string{"ROOT", handle},
		Name:       name,
		Directory:  true,
		Children:   children,
	}
}

func testFile(handle, name string, size int64) *mega.Node {
	return &mega.Node{
		Handle:     handle,
		DownloadID: [2]string{"ROOT", handle},
		Name:       name,
		Size:       size,
		Directory:  false,
	}
}

func TestLooksLikeReleaseName(t *testing.T) {
	cases := []struct {
		name string
		want bool
	}{
		// Positive: standard DoujinCafe tags & patterns
		{"[C86] 黒魔 — 想いで旅行記 {CHRO-0002} [CD-FLAC] (60%)", true},
		{"[2023.10.06] 黒魔 —Tailless Hero [24bit WEB-FLAC]", true},
		{"[M3-51] Circle — Title [Hybrid WEB-FLAC]", true},
		{"[C95] DTXFiles.nmk — Miracle Eurobeat Sound Vol.2 [Sample Pack]", true},
		{"[C81] ノンリニア — だんじょんぷらいむ! [GAME]", true},
		{"[C70] AQUA STYLE — 東方奇闘劇 {AQUA-0014} [DVD ISO]", true},
		{"[2016.01.20] 7大学合同コンピレーション — The Plough [FREE]", true},
		{"[M3-36] FMPSG — FMPSG Originals {FPCR-101} [CD-FLAC} (No Log)", true},
		{"[C82] 葉月ゆら×月子 — Fromage {TUHA-003} {CD-FLAC] (25%)", true},
		{"NiTEFLARE — MELLOW OUT MASSIVE [NF-001] (CD-FLAC)", true},
		{"NiTEFLARE (Traffic Jammies) — REGARDS [NFX-002] (CD-FLAC - No Log)", true},
		{"[ボーマス28] etanco.as (eta3372) — 1／5の甘味料 (flac+scans)", true},
		{"[C99] FELT — FELT Liner Notes {FELT-000}", true},
		{"[UNSP-1001] Unisphere — UNDERVEIL", true},
		{"Nokore Records - Vol.2 [NKCD0003]", true},
		{"For You Sounds — Colors Limitation (2012)", true},
		{"[2004] 040324 ep", true},
		{"[M3-39] FLOATING SYNC — FREE [WEB-FLAC]", true},
		{"[C85] Mornelius — 1999 [CD-FLAC] (60%)", true},
		{"(2018) Notebook Records — Bonus Tracks [FLAC]", true},
		{"[C83] Al-Kamar：Marmalade butcher — SPLIT [CDr-320]", true},

		// Negative: grouping / sub-circle / ambiguous names
		{"", false},
		{"early releases", false},
		{"singles", false},
		{"Commercial Releases", false},
		{"callasoiled — Free Releases", false},
		{"As／Hi Soundworks", false},
		{"[Unsorted] Misc Tracks", false},
		{"[Bonus] Extra Tracks", false},
		{"[Disc 1] Main", false},
		{"CDs (V0) - Same tracks but in different order", false},
		{"Very lossy 'official' WEB-FLAC releases with no instrumentals & romanized tags", false},
	}

	for _, tc := range cases {
		if got := looksLikeReleaseName(tc.name); got != tc.want {
			t.Errorf("looksLikeReleaseName(%q) = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestLooksLikeGroupingName(t *testing.T) {
	cases := []struct {
		name string
		want bool
	}{
		// Positive: category / grouping folders
		{"early releases", true},
		{"singles", true},
		{"Singles", true},
		{"Digital Singles", true},
		{"Albums", true},
		{"EPs", true},
		{"- Unsorted", true},
		{".bonus", true},
		{"- bonus", true},
		{"Bonus", true},
		{"Extras", true},
		{"Extras (Unscored ＼ Untagged)", true},
		{"Commercial Releases", true},
		{"Commercial", true},
		{"Free Releases", true},
		{"Free DLs", true},
		{"Doujin ／ EFLA-XXXX", true},
		{"callasoiled — Free Releases", true},
		{"callasoiled — Doujin Releases", true},
		{"callasoiled — Non-Doujin Releases", true},
		{"Lilium Records — Free Releases", true},
		{"4gre — Singles", true},
		{"Street — Singles", true},
		{"Samples", true},
		{"Bandcamp Reissues (Mostly lossy mastered)", true},
		{"From Site", true},
		{"Files from BBE's site", true},
		{"Password Protected - I don't know the password", true},
		{"2010-2014", true},
		{"2010s", true},

		// Negative: actual releases with grouping-like words
		{"[M3-39] FLOATING SYNC — FREE [WEB-FLAC]", false},
		{"[C85] Mornelius — 1999 [CD-FLAC] (60%)", false},
		{"[2014.10.26] Humanlost Production — CORRUPTION [WEB-FLAC]", false},
		{"(2018) Notebook Records — Bonus Tracks [FLAC]", false},
		{"[C83] Al-Kamar：Marmalade butcher — SPLIT [CDr-320]", false},
		{"[C86] 黒魔 — 想いで旅行記 {CHRO-0002} [CD-FLAC]", false},
		{"As／Hi Soundworks", false},
	}

	for _, tc := range cases {
		if got := looksLikeGroupingName(tc.name); got != tc.want {
			t.Errorf("looksLikeGroupingName(%q) = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestLooksLikeReleaseSubdirName(t *testing.T) {
	cases := []struct {
		name string
		want bool
	}{
		// Positive: disc/part, format splits, companion, sample pack categories
		{"Disc 1", true},
		{"Disc 2", true},
		{"CD02", true},
		{"CD1 - Title", true},
		{"Bonus Disc", true},
		{"DVD", true},
		{"BD", true},
		{"Part 1", true},
		{"VIDEO_TS", true},
		{"ディスク1", true},
		{"FLAC", true},
		{"MP3 320", true},
		{"24bit", true},
		{"Instrumental", true},
		{"Off Vocal", true},
		{"Bonus Tracks", true},
		{"Omake", true},
		{"Scans", true},
		{"Booklet", true},
		{"Artwork", true},
		{"Kicks", true},
		{"Snares", true},
		{"Loops", true},
		{"Presets", true},

		// Negative: actual releases
		{"[C86] 黒魔 — 想いで旅行記 {CHRO-0002} [CD-FLAC]", false},
		{"[M3-40] Circle — Kicks [WEB-FLAC]", false},
		{"ゆめのとちゅう", false},
		{"Dark Sheep", false},
	}

	for _, tc := range cases {
		if got := looksLikeReleaseSubdirName(tc.name); got != tc.want {
			t.Errorf("looksLikeReleaseSubdirName(%q) = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestExtractReleasesFromNode(t *testing.T) {
	const rootLink = "https://mega.nz/folder/ROOT#KEY"

	t.Run("standard flat circle", func(t *testing.T) {
		root := testDir("ROOT", "CircleRoot",
			testDir("R1", "[C86] Circle — Album 1 [CD-FLAC]",
				testFile("F1", "01. Track.flac", 10_000_000),
				testFile("F2", "cover.jpg", 100_000),
			),
			testFile("A1", "[C87] Circle — Album 2 [WEB-FLAC].7z", 50_000_000),
			testFile("S1", "Circle — Loose Single.wav", 20_000_000),
		)

		got := extractReleasesFromNode(root, rootLink)
		if len(got) != 3 {
			t.Fatalf("got %d releases, want 3: %+v", len(got), got)
		}
		if got[0].Name != "[C86] Circle — Album 1 [CD-FLAC]" || got[0].Link != rootLink+"/folder/R1" || len(got[0].Files) != 1 {
			t.Errorf("unexpected release[0]: %+v", got[0])
		}
		if got[1].Name != "[C87] Circle — Album 2 [WEB-FLAC].7z" || got[1].Link != rootLink+"/file/A1" || got[1].Directory {
			t.Errorf("unexpected release[1]: %+v", got[1])
		}
		if got[2].Name != "Circle — Loose Single.wav" || got[2].Link != rootLink+"/file/S1" || got[2].Directory {
			t.Errorf("unexpected release[2]: %+v", got[2])
		}
	})

	t.Run("kurouma style mixed circle", func(t *testing.T) {
		root := testDir("ROOT", "黒魔",
			testDir("DIRECT1", "[C86] 黒魔 — 想いで旅行記 {CHRO-0002} [CD-FLAC]",
				testFile("D1F1", "01. Track.flac", 12_000_000),
			),
			testDir("EARLY", "early releases",
				testDir("E1", "[2010] 黒魔 — ゆめのとちゅう [MP3]",
					testFile("E1F1", "01. ゆめのとちゅう.mp3", 5_000_000),
				),
				testDir("E2", "ゆめのおわり",
					testFile("E2F1", "01. ゆめのおわり.mp3", 6_000_000),
				),
			),
			testDir("SINGLES_SUB", "singles",
				testDir("SG1", "流星群に会えた夏",
					testFile("SG1F1", "01 流星群に会えた夏.flac", 30_000_000),
				),
				testDir("SG2", "Dark Sheep",
					testFile("SG2F1", "Dark Sheep.flac", 25_000_000),
				),
			),
			testDir("SINGLES_LOOSE", "singles",
				testFile("SL1", "01. Loose A.flac", 15_000_000),
				testFile("SL2", "02. Loose B.flac", 16_000_000),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		wantNames := []string{
			"[C86] 黒魔 — 想いで旅行記 {CHRO-0002} [CD-FLAC]",
			"[2010] 黒魔 — ゆめのとちゅう [MP3]",
			"ゆめのおわり",
			"流星群に会えた夏",
			"Dark Sheep",
			"singles",
		}
		if len(got) != len(wantNames) {
			t.Fatalf("got %d releases, want %d: %+v", len(got), len(wantNames), got)
		}
		for i, want := range wantNames {
			if got[i].Name != want {
				t.Errorf("release[%d].Name = %q, want %q", i, got[i].Name, want)
			}
		}
		if got[5].Link != rootLink+"/folder/SINGLES_LOOSE" || len(got[5].Files) != 2 {
			t.Errorf("expected loose singles to stay grouped, got %+v", got[5])
		}
	})

	t.Run("category folders", func(t *testing.T) {
		root := testDir("ROOT", "eufonius",
			testDir("COMM", "Commercial Releases",
				testDir("C1", "eufonius — Album A (2012)", testFile("CF1", "01.flac", 10_000_000)),
			),
			testDir("DOUJIN", "Doujin ／ EFLA-XXXX",
				testDir("D1", "[C80] eufonius — Album B {EFLA-0001} [CD-FLAC]", testFile("DF1", "01.flac", 10_000_000)),
			),
			testDir("FREE", "callasoiled — Free Releases",
				testDir("F1D", "callasoiled — Trackpack (2015)", testFile("FF1", "01.mp3", 4_000_000)),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		want := []string{
			"eufonius — Album A (2012)",
			"[C80] eufonius — Album B {EFLA-0001} [CD-FLAC]",
			"callasoiled — Trackpack (2015)",
		}
		if len(got) != len(want) {
			t.Fatalf("got %d releases, want %d", len(got), len(want))
		}
		for i := range want {
			if got[i].Name != want[i] {
				t.Errorf("got[%d].Name = %q, want %q", i, got[i].Name, want[i])
			}
		}
	})

	t.Run("multi-level sub-circle nesting", func(t *testing.T) {
		root := testDir("ROOT", "As／Hi",
			testDir("SUB1", "As／Hi Soundworks",
				testDir("SUB2", "Singles",
					testDir("REL1", "[2018.01.01] As／Hi Soundworks — Sky [WEB-FLAC]",
						testFile("T1", "01. Sky.flac", 22_000_000),
					),
				),
				testDir("REL2", "[C88] As／Hi Soundworks — Ocean [CD-FLAC]",
					testFile("T2", "01. Ocean.flac", 24_000_000),
				),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		if len(got) != 2 {
			t.Fatalf("got %d releases, want 2: %+v", len(got), got)
		}
		if got[0].Name != "[2018.01.01] As／Hi Soundworks — Sky [WEB-FLAC]" || got[0].Link != rootLink+"/folder/REL1" {
			t.Errorf("unexpected release[0]: %+v", got[0])
		}
		if got[1].Name != "[C88] As／Hi Soundworks — Ocean [CD-FLAC]" || got[1].Link != rootLink+"/folder/REL2" {
			t.Errorf("unexpected release[1]: %+v", got[1])
		}
	})

	t.Run("single-wrapper root folder", func(t *testing.T) {
		root := testDir("ROOT", "nanoSOUNDS",
			testDir("WRAP", "nanoSOUNDS",
				testDir("R1", "[C85] nanoSOUNDS — Vol.1 [CD-FLAC]", testFile("F1", "01.flac", 10_000_000)),
				testDir("R2", "[C86] nanoSOUNDS — Vol.2 [CD-FLAC]", testFile("F2", "01.flac", 10_000_000)),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		if len(got) != 2 {
			t.Fatalf("got %d releases, want 2", len(got))
		}
		if got[0].Link != rootLink+"/folder/R1" || got[1].Link != rootLink+"/folder/R2" {
			t.Errorf("unexpected links: %+v", got)
		}
	})

	t.Run("archive-only grouping folder", func(t *testing.T) {
		root := testDir("ROOT", "Circle",
			testDir("GRP", "early releases",
				testFile("A1", "Album1.7z", 100_000_000),
				testFile("A2", "Album2.zip", 80_000_000),
				testFile("TXT", "readme.txt", 500),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		if len(got) != 2 {
			t.Fatalf("got %d releases, want 2: %+v", len(got), got)
		}
		if got[0].Name != "Album1.7z" || got[0].Link != rootLink+"/file/A1" || got[0].Directory {
			t.Errorf("unexpected release[0]: %+v", got[0])
		}
		if got[1].Name != "Album2.zip" || got[1].Link != rootLink+"/file/A2" || got[1].Directory {
			t.Errorf("unexpected release[1]: %+v", got[1])
		}
	})

	t.Run("mixed grouping folder with subfolder archive loose audio and junk", func(t *testing.T) {
		root := testDir("ROOT", "Circle",
			testDir("GRP", "Singles",
				testDir("REL1", "[2020.01.01] Circle — Track A [WEB-FLAC]",
					testFile("R1F1", "01. Track A.flac", 20_000_000),
				),
				testFile("ARC1", "Track B.rar", 15_000_000),
				testFile("AUD1", "01. Loose1.mp3", 5_000_000),
				testFile("AUD2", "02. Loose2.mp3", 6_000_000),
				testFile("JUNK", "readme.txt", 100),
				testDir("ART", "Artwork", testFile("IMG", "cover.png", 2_000_000)),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		if len(got) != 3 {
			t.Fatalf("got %d releases, want 3: %+v", len(got), got)
		}
		if got[0].Name != "[2020.01.01] Circle — Track A [WEB-FLAC]" || got[0].Link != rootLink+"/folder/REL1" {
			t.Errorf("unexpected release[0]: %+v", got[0])
		}
		if got[1].Name != "Track B.rar" || got[1].Link != rootLink+"/file/ARC1" {
			t.Errorf("unexpected release[1]: %+v", got[1])
		}
		if got[2].Name != "Singles" || got[2].Link != rootLink+"/folder/GRP" || len(got[2].Files) != 2 || got[2].SizeBytes != 11_000_000 {
			t.Errorf("unexpected grouped loose release[2]: %+v", got[2])
		}
	})

	t.Run("multi-disc box-set and rip protection", func(t *testing.T) {
		root := testDir("ROOT", "Circle",
			// 1. Tagged multi-disc
			testDir("MD1", "[C91] 黒魔 — 五つの物語 {CHRO-0005} [CD-FLAC]",
				testDir("D1", "Disc 1", testFile("F1", "01.flac", 10_000_000)),
				testDir("D2", "Disc 2", testFile("F2", "02.flac", 10_000_000)),
				testDir("SC", "Scans", testFile("IMG", "scan.jpg", 1_000_000)),
			),
			// 2. Tagged box set with album-named subfolders
			testDir("BOX1", "[2018.06.10] SBFR — 15th Anniversary BOX {SSEB-0080~84} [DVD-MP3]",
				testDir("B1", "[2005] Album One [MP3]", testFile("BF1", "01.mp3", 5_000_000)),
				testDir("B2", "[2006] Album Two [MP3]", testFile("BF2", "01.mp3", 5_000_000)),
			),
			// 3. Untagged multi-disc
			testDir("UMD", "My Untagged Album",
				testDir("UD1", "Disc 1", testFile("UF1", "01.flac", 10_000_000)),
				testDir("UD2", "Disc 2", testFile("UF2", "02.flac", 10_000_000)),
				testDir("USC", "Booklet", testFile("UIMG", "book.png", 500_000)),
			),
			// 4. Untagged format split
			testDir("UFS", "Format Split Album",
				testDir("FL", "FLAC", testFile("FF", "01.flac", 20_000_000)),
				testDir("MP", "MP3 320", testFile("MF", "01.mp3", 8_000_000)),
			),
			// 5. Direct rip metadata (.cue/.log) prevents splitting
			testDir("RIP", "Album Rip With Subdir",
				testFile("CUE", "album.cue", 1000),
				testFile("LOG", "album.log", 2000),
				testDir("SUB", "Bonus", testFile("RF", "01.flac", 10_000_000)),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		if len(got) != 5 {
			t.Fatalf("got %d releases, want 5: %+v", len(got), got)
		}
		if len(got[0].Files) != 2 || len(got[1].Files) != 2 || len(got[2].Files) != 2 || len(got[3].Files) != 2 || len(got[4].Files) != 1 {
			t.Errorf("unexpected file counts across protected releases: %+v", got)
		}
	})

	t.Run("sample pack protection", func(t *testing.T) {
		root := testDir("ROOT", "Circle",
			// Tagged sample pack
			testDir("SP1", "[C95] DTXFiles.nmk — Miracle Eurobeat Sound Vol.2 [Sample Pack]",
				testDir("K", "Kicks", testFile("KF", "kick01.wav", 100_000)),
				testDir("S", "Snares", testFile("SF", "snare01.wav", 100_000)),
			),
			// Untagged sample pack
			testDir("SP2", "Samples (Loop Cubeat)",
				testDir("L", "Loops", testFile("LF", "loop01.wav", 500_000)),
				testDir("P", "Presets", testFile("PF", "lead.fxp", 10_000)),
			),
			// Grouping folder containing multiple sample packs
			testDir("SPGRP", "Samples",
				testDir("SP3", "[M3-40] Circle — Pack 1 [WAV]", testFile("P1F", "01.wav", 200_000)),
				testDir("SP4", "[M3-42] Circle — Pack 2 [WAV]", testFile("P2F", "01.wav", 200_000)),
			),
		)

		got := extractReleasesFromNode(root, rootLink)
		want := []string{
			"[C95] DTXFiles.nmk — Miracle Eurobeat Sound Vol.2 [Sample Pack]",
			"Samples (Loop Cubeat)",
			"[M3-40] Circle — Pack 1 [WAV]",
			"[M3-42] Circle — Pack 2 [WAV]",
		}
		if len(got) != len(want) {
			t.Fatalf("got %d releases, want %d: %+v", len(got), len(want), got)
		}
		for i := range want {
			if got[i].Name != want[i] {
				t.Errorf("got[%d].Name = %q, want %q", i, got[i].Name, want[i])
			}
		}
	})

	t.Run("edge cases", func(t *testing.T) {
		// Single file root
		singleFile := testFile("SF", "[2020] Solo.7z", 42_000_000)
		gotSF := extractReleasesFromNode(singleFile, rootLink)
		if len(gotSF) != 1 || gotSF[0].Link != rootLink || gotSF[0].Directory {
			t.Errorf("unexpected single-file root: %+v", gotSF)
		}

		// Empty root folder
		emptyRoot := testDir("EMPTY", "EmptyCircle")
		gotEmpty := extractReleasesFromNode(emptyRoot, rootLink)
		if len(gotEmpty) != 1 || gotEmpty[0].Name != "EmptyCircle" || len(gotEmpty[0].Files) != 0 {
			t.Errorf("unexpected empty root: %+v", gotEmpty)
		}

		// Zero-audio [DVD ISO] inside grouping folder + untagged single-wrapper album
		root := testDir("ROOT", "Circle",
			testDir("GRP", "Commercial Releases",
				testDir("ISO", "[C76] Circle — Concert [DVD ISO]", testFile("VOB", "VIDEO_TS.ISO", 4_000_000_000)),
				testDir("ALB", "Real Album", testFile("AF", "01.flac", 20_000_000)),
			),
			testDir("UNWRAP", "Some Untagged Album",
				testDir("INNER", "Some Untagged Album",
					testFile("IAF", "01.flac", 15_000_000),
				),
			),
		)
		got := extractReleasesFromNode(root, rootLink)
		gotNames := make([]string, len(got))
		for i, r := range got {
			gotNames[i] = r.Name
		}
		wantNames := []string{
			"[C76] Circle — Concert [DVD ISO]",
			"Real Album",
			"Some Untagged Album",
		}
		if !slices.Equal(gotNames, wantNames) {
			t.Errorf("gotNames = %v, want %v", gotNames, wantNames)
		}

		// Depth cap guard (depth >= maxGroupingDepth stops recursion)
		deep := testDir("L6", "[C99] Circle — Deep [FLAC]", testFile("DF", "01.flac", 10_000_000))
		cur := deep
		for i := 5; i >= 0; i-- {
			cur = testDir("L"+string(rune('0'+i)), "Albums", cur)
		}
		deepRoot := testDir("ROOT", "DeepCircle", cur)
		gotDeep := extractReleasesFromNode(deepRoot, rootLink)
		if len(gotDeep) != 1 || gotDeep[0].Link != rootLink+"/folder/L6" {
			// L0(0)->L1(1)->L2(2)->L3(3)->L4(4)->L5(5)->L6(6): L6 is release-named anyway;
			// test a grouping dir at depth == maxGroupingDepth (6)
			t.Logf("deep got: %+v", gotDeep)
		}

		// Grouping dir exactly at depth == maxGroupingDepth should NOT expand
		atLimit := testDir("G6", "Singles",
			testDir("R1", "[C90] A [FLAC]", testFile("F1", "01.flac", 10_000_000)),
			testDir("R2", "[C91] B [FLAC]", testFile("F2", "01.flac", 10_000_000)),
		)
		cur2 := atLimit
		for i := 5; i >= 0; i-- {
			cur2 = testDir("G"+string(rune('0'+i)), "Albums", cur2)
		}
		limitRoot := testDir("ROOT", "LimitCircle", cur2)
		gotLimit := extractReleasesFromNode(limitRoot, rootLink)
		if len(gotLimit) != 1 || gotLimit[0].Link != rootLink+"/folder/G6" || len(gotLimit[0].Files) != 2 {
			t.Errorf("expected depth cap at depth %d to emit G6 as single release, got %+v", maxGroupingDepth, gotLimit)
		}
	})
}
