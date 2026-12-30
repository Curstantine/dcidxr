package model

type ChannelGroup string

const (
	GroupCollections ChannelGroup = "collections"
	GroupMissing     ChannelGroup = "missing"
	GroupMisc        ChannelGroup = "misc"
	GroupOST         ChannelGroup = "ost"
	GroupUpload      ChannelGroup = "upload"
	GroupChangeLog   ChannelGroup = "change-log"
)

// AllGroups returns a fresh slice of all supported Discord channel groups.
func AllGroups() []ChannelGroup {
	return []ChannelGroup{
		GroupCollections,
		GroupMissing,
		GroupMisc,
		GroupOST,
		GroupUpload,
		GroupChangeLog,
	}
}

type ShareChannel string

const (
	ShareMisc   ShareChannel = "misc"
	ShareOST    ShareChannel = "ost"
	ShareUpload ShareChannel = "upload"
)

// ShareChannels returns a fresh slice of all sharing channels.
func ShareChannels() []ShareChannel {
	return []ShareChannel{ShareMisc, ShareOST, ShareUpload}
}

type CircleStatus string

const (
	StatusMissing    CircleStatus = "missing"
	StatusIncomplete CircleStatus = "incomplete"
	StatusComplete   CircleStatus = "complete"
)

type EntrySource string

const (
	SourceDiscord EntrySource = "discord"
	SourceWeb     EntrySource = "web"
)

type MissingFormat string

const (
	MissingAny      MissingFormat = "any"
	MissingLossless MissingFormat = "lossless"
	MissingLog100   MissingFormat = "log100"
	MissingOther    MissingFormat = "other"
)

type ShareFormatKind string

const (
	FormatLossless ShareFormatKind = "lossless"
	FormatLossy    ShareFormatKind = "lossy"
	FormatOther    ShareFormatKind = "other"
)

type LinkCheckStatus string

const (
	LinkStatusAlive   LinkCheckStatus = "alive"
	LinkStatusDead    LinkCheckStatus = "dead"
	LinkStatusUnknown LinkCheckStatus = "unknown"
)

type ShareLinkStatus string

const (
	ReleaseLinksUnchecked ShareLinkStatus = "unchecked"
	ReleaseLinksAlive     ShareLinkStatus = "alive"
	ReleaseLinksPartial   ShareLinkStatus = "partial"
	ReleaseLinksDead      ShareLinkStatus = "dead"
	ReleaseLinksUnknown   ShareLinkStatus = "unknown"
)

type ChangeLogAction string

const (
	ActionAdded    ChangeLogAction = "added"
	ActionRetagged ChangeLogAction = "retagged"
	ActionRemoved  ChangeLogAction = "removed"
	ActionChanged  ChangeLogAction = "changed"
	ActionUpdated  ChangeLogAction = "updated"
	ActionOther    ChangeLogAction = "other"
)

type ServerMetaKey string

const (
	MetaLastCrawled          ServerMetaKey = "last_crawled"
	MetaLastIndexed          ServerMetaKey = "last_indexed"
	MetaLastMissingIndexed   ServerMetaKey = "last_missing_indexed"
	MetaLastMiscIndexed        ServerMetaKey = "last_misc_indexed"
	MetaLastOSTIndexed         ServerMetaKey = "last_ost_indexed"
	MetaLastUploadIndexed      ServerMetaKey = "last_upload_indexed"
	MetaLastMiscLinksChecked   ServerMetaKey = "last_misc_links_checked"
	MetaLastOSTLinksChecked    ServerMetaKey = "last_ost_links_checked"
	MetaLastUploadLinksChecked ServerMetaKey = "last_upload_links_checked"
	MetaLastChangeLogIndexed   ServerMetaKey = "last_change_log_indexed"
	MetaStatusAnnouncement   ServerMetaKey = "status_announcement"
)

type SyncEntityType string

const (
	SyncEntityCollectionCircle   SyncEntityType = "collection_circle"
	SyncEntityMissingDiscography SyncEntityType = "missing_discography"
	SyncEntityChangeLog          SyncEntityType = "change_log"
	SyncEntitySharedRelease      SyncEntityType = "shared_release"
	SyncEntityUploadRequest      SyncEntityType = "upload_request"
)

// Discord export types

type DiscordGuild struct {
	ID string `json:"id"`
}

type DiscordChannel struct {
	ID string `json:"id"`
}

type DiscordAuthor struct {
	Name     string `json:"name,omitempty"`
	Nickname string `json:"nickname,omitempty"`
	IsBot    bool   `json:"isBot,omitempty"`
}

type DiscordMention struct {
	Name     string `json:"name,omitempty"`
	Nickname string `json:"nickname,omitempty"`
}

type DiscordAttachment struct {
	ID            string `json:"id"`
	URL           string `json:"url"`
	FileName      string `json:"fileName,omitempty"`
	FileSizeBytes int64  `json:"fileSizeBytes,omitempty"`
}

type DiscordReference struct {
	MessageID string `json:"messageId"`
}

type DiscordMessage struct {
	ID              string              `json:"id"`
	Type            string              `json:"type,omitempty"`
	Timestamp       string              `json:"timestamp"`
	TimestampEdited *string             `json:"timestampEdited,omitempty"`
	IsPinned        bool                `json:"isPinned,omitempty"`
	Content         string              `json:"content,omitempty"`
	Author          *DiscordAuthor      `json:"author,omitempty"`
	Mentions        []DiscordMention    `json:"mentions,omitempty"`
	Attachments     []DiscordAttachment `json:"attachments,omitempty"`
	Reference       *DiscordReference   `json:"reference,omitempty"`
}

type DiscordExportPayload struct {
	Guild    *DiscordGuild    `json:"guild,omitempty"`
	Channel  *DiscordChannel  `json:"channel,omitempty"`
	Messages []DiscordMessage `json:"messages"`
}

// Collections pipeline types

type GroupBase struct {
	Circle           string   `json:"circle"`
	Links            []string `json:"links"`
	MessageID        *string  `json:"messageId"`
	MissingMessageID *string  `json:"missingMessageId"`
	Status           *string  `json:"status"`
	StatusMeta       *string  `json:"statusMeta"`
	CreatedAt        *string  `json:"createdAt,omitempty"`
	ModifiedAt       *string  `json:"modifiedAt,omitempty"`
}

type TransformOutputPayload struct {
	Groups []GroupBase `json:"groups"`
}

type ReleaseFile struct {
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
}

type CoverCandidate struct {
	FolderID  string `json:"folderId"`
	Handle    string `json:"handle"`
	FileName  string `json:"fileName"`
	SizeBytes int64  `json:"sizeBytes"`
	Key       string `json:"key"`
}

type Release struct {
	Name      string           `json:"name"`
	Link      string           `json:"link"`
	Directory bool             `json:"directory"`
	SizeBytes int64            `json:"sizeBytes"`
	Files     []ReleaseFile    `json:"files"`
	Covers    []CoverCandidate `json:"covers,omitempty"`
}

type CrawledGroup struct {
	GroupBase
	Releases []Release `json:"releases"`
	Errors   []string  `json:"errors"`
}

type CrawlOutputPayload struct {
	Groups []CrawledGroup `json:"groups"`
}

// Missing pipeline types

type MissingReleaseEntry struct {
	Format      MissingFormat `json:"format"`
	FormatLabel string        `json:"formatLabel"`
	Content     string        `json:"content"`
	Position    int           `json:"position"`
}

type MissingDiscographyEntry struct {
	CircleName   string                `json:"circleName"`
	MessageID    string                `json:"messageId"`
	MessageIndex int                   `json:"messageIndex"`
	MessageIDs   []string              `json:"messageIds"`
	Releases     []MissingReleaseEntry `json:"releases"`
	Notes        *string               `json:"notes"`
	CreatedAt    *string               `json:"createdAt,omitempty"`
	ModifiedAt   *string               `json:"modifiedAt,omitempty"`
}

type MissingTransformOutputPayload struct {
	GuildID       string                    `json:"guildId"`
	ChannelID     string                    `json:"channelId"`
	Discographies []MissingDiscographyEntry `json:"discographies"`
}

// Sharing pipeline types

type SharedDownloadLinkEntry struct {
	Label     *string         `json:"label"`
	URL       string          `json:"url"`
	Host      string          `json:"host"`
	Status    LinkCheckStatus `json:"status,omitempty"`
	CheckedAt *string         `json:"checkedAt,omitempty"`
	Reason    *string         `json:"reason,omitempty"`
}

// DeriveReleaseLinkStatus computes the aggregate link_status for a release's download links.
func DeriveReleaseLinkStatus(links []SharedDownloadLinkEntry) ShareLinkStatus {
	if len(links) == 0 {
		return ReleaseLinksUnchecked
	}
	var aliveCount, deadCount, unknownCount int
	for _, link := range links {
		switch link.Status {
		case LinkStatusAlive:
			aliveCount++
		case LinkStatusDead:
			deadCount++
		case LinkStatusUnknown:
			unknownCount++
		}
	}
	switch {
	case aliveCount > 0 && deadCount == 0:
		return ReleaseLinksAlive
	case aliveCount > 0 && deadCount > 0:
		return ReleaseLinksPartial
	case deadCount == len(links):
		return ReleaseLinksDead
	case deadCount > 0 || unknownCount > 0:
		return ReleaseLinksUnknown
	default:
		return ReleaseLinksUnchecked
	}
}

type SharedInfoLinkEntry struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type SharedAttachmentSource struct {
	ID            string `json:"id"`
	URL           string `json:"url"`
	FileName      string `json:"fileName"`
	FileSizeBytes int64  `json:"fileSizeBytes"`
}

type SharedReleaseEntry struct {
	MessageID     string                    `json:"messageId"`
	CreatedAt     string                    `json:"createdAt"`
	AuthorName    *string                   `json:"authorName"`
	Title         string                    `json:"title"`
	Event         *string                   `json:"event"`
	Artist        *string                   `json:"artist"`
	Catalog       *string                   `json:"catalog"`
	Format        *string                   `json:"format"`
	FormatKind    ShareFormatKind           `json:"formatKind"`
	Genre         *string                   `json:"genre"`
	DownloadLinks []SharedDownloadLinkEntry `json:"downloadLinks"`
	InfoLinks     []SharedInfoLinkEntry     `json:"infoLinks"`
	Attachments   []SharedAttachmentSource  `json:"attachments"`
	Notes         *string                   `json:"notes"`
	ModifiedAt    *string                   `json:"modifiedAt,omitempty"`
}

type SharingTransformOutputPayload struct {
	Channel   ShareChannel         `json:"channel"`
	GuildID   string               `json:"guildId"`
	ChannelID string               `json:"channelId"`
	Releases  []SharedReleaseEntry `json:"releases"`
}

type DownloadedImageRecord struct {
	Key               string `json:"key"`
	SHA256            string `json:"sha256,omitempty"`
	MessageID         string `json:"messageId"`
	AttachmentID      string `json:"attachmentId"`
	LocalPath         string `json:"localPath"`
	SizeBytes         int64  `json:"sizeBytes"`
	OriginalSizeBytes int64  `json:"originalSizeBytes"`
}

type CollectionCoversManifestPayload struct {
	Images map[string]DownloadedImageRecord    `json:"images"`
	Errors map[string]ImageDownloadErrorRecord `json:"errors"`
}

type CollectionCoversIndexPayload struct {
	CoversByReleaseLink map[string][]string `json:"coversByReleaseLink"`
}

type ImageDownloadErrorRecord struct {
	Key          string `json:"key"`
	MessageID    string `json:"messageId"`
	AttachmentID string `json:"attachmentId"`
	URL          string `json:"url"`
	Reason       string `json:"reason"`
	Status       *int   `json:"status,omitempty"`
}

type SharingImageManifestPayload struct {
	Channel ShareChannel                        `json:"channel"`
	Images  map[string]DownloadedImageRecord    `json:"images"`
	Errors  map[string]ImageDownloadErrorRecord `json:"errors"`
}

type SharingImagesIndexPayload struct {
	Channel           ShareChannel        `json:"channel"`
	ImagesByMessageID map[string][]string `json:"imagesByMessageId"`
}

// Change-log pipeline types

type ChangeLogEntryItem struct {
	MessageID           string          `json:"messageId"`
	MessageIndex        int             `json:"messageIndex"`
	CollectionMessageID *string         `json:"collectionMessageId"`
	CreatedAt           string          `json:"createdAt"`
	Action              ChangeLogAction `json:"action"`
	CircleName          *string         `json:"circleName"`
	Releases            []string        `json:"releases"`
	PreviousFormat      *string         `json:"previousFormat"`
	Notes               *string         `json:"notes"`
	ModifiedAt          *string         `json:"modifiedAt,omitempty"`
}

type ChangeLogTransformOutputPayload struct {
	GuildID   string               `json:"guildId"`
	ChannelID string               `json:"channelId"`
	Entries   []ChangeLogEntryItem `json:"entries"`
}
