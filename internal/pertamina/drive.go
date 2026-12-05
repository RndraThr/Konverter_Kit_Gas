package pertamina

import (
	"context"
	"fmt"
	"io"
	"strings"

	"google.golang.org/api/drive/v3"
	"google.golang.org/api/googleapi"
)

const driveFolderMime = "application/vnd.google-apps.folder"

// DriveItem is a file or folder as the feature shows it.
type DriveItem struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	MimeType       string   `json:"mime_type"`
	IsFolder       bool     `json:"is_folder"`
	Size           int64    `json:"size"`
	ModifiedTime   string   `json:"modified_time"`
	WebViewLink    string   `json:"web_view_link"`
	CanAddChildren bool     `json:"can_add_children"`
	Parents        []string `json:"-"`
}

// itemLink is the link written to the sheet for a Drive file or folder.
func itemLink(item DriveItem) string {
	if item.WebViewLink != "" {
		return item.WebViewLink
	}
	if item.IsFolder {
		return "https://drive.google.com/drive/folders/" + item.ID
	}
	return "https://drive.google.com/file/d/" + item.ID + "/view"
}

// driveAPI is the narrow part of Drive v3 the feature uses; tests fake it.
type driveAPI interface {
	get(ctx context.Context, id string) (DriveItem, error)
	list(ctx context.Context, folderID, pageToken string) ([]DriveItem, string, error)
	findChild(ctx context.Context, parentID, name string, folder bool) (DriveItem, bool, error)
	createFolder(ctx context.Context, parentID, name string) (DriveItem, error)
	upload(ctx context.Context, parentID, name, mimeType string, content io.Reader) (DriveItem, error)
}

const driveItemFields = "id,name,mimeType,size,modifiedTime,webViewLink,parents,capabilities(canAddChildren)"

type realDrive struct{ service *drive.Service }

func toDriveItem(file *drive.File) DriveItem {
	item := DriveItem{
		ID: file.Id, Name: file.Name, MimeType: file.MimeType, IsFolder: file.MimeType == driveFolderMime,
		Size: file.Size, ModifiedTime: file.ModifiedTime, WebViewLink: file.WebViewLink, Parents: file.Parents,
	}
	if file.Capabilities != nil {
		item.CanAddChildren = file.Capabilities.CanAddChildren
	}
	return item
}

func escapeDriveQuery(value string) string {
	return strings.ReplaceAll(strings.ReplaceAll(value, `\`, `\\`), `'`, `\'`)
}

func (d realDrive) get(ctx context.Context, id string) (DriveItem, error) {
	file, err := d.service.Files.Get(id).Fields(driveItemFields).SupportsAllDrives(true).Context(ctx).Do()
	if err != nil {
		return DriveItem{}, fmt.Errorf("read drive item: %w", err)
	}
	return toDriveItem(file), nil
}

func (d realDrive) list(ctx context.Context, folderID, pageToken string) ([]DriveItem, string, error) {
	call := d.service.Files.List().
		Q(fmt.Sprintf("'%s' in parents and trashed = false", escapeDriveQuery(folderID))).
		Fields(googleapi.Field("nextPageToken, files(" + driveItemFields + ")")).
		OrderBy("folder,name").PageSize(200).
		SupportsAllDrives(true).IncludeItemsFromAllDrives(true).Context(ctx)
	if pageToken != "" {
		call = call.PageToken(pageToken)
	}
	result, err := call.Do()
	if err != nil {
		return nil, "", fmt.Errorf("list drive folder: %w", err)
	}
	items := make([]DriveItem, 0, len(result.Files))
	for _, file := range result.Files {
		items = append(items, toDriveItem(file))
	}
	return items, result.NextPageToken, nil
}

func (d realDrive) findChild(ctx context.Context, parentID, name string, folder bool) (DriveItem, bool, error) {
	query := fmt.Sprintf("'%s' in parents and name = '%s' and trashed = false", escapeDriveQuery(parentID), escapeDriveQuery(name))
	if folder {
		query += " and mimeType = '" + driveFolderMime + "'"
	}
	result, err := d.service.Files.List().Q(query).Fields(googleapi.Field("files(" + driveItemFields + ")")).PageSize(1).
		SupportsAllDrives(true).IncludeItemsFromAllDrives(true).Context(ctx).Do()
	if err != nil {
		return DriveItem{}, false, fmt.Errorf("find drive item %q: %w", name, err)
	}
	if len(result.Files) == 0 {
		return DriveItem{}, false, nil
	}
	return toDriveItem(result.Files[0]), true, nil
}

func (d realDrive) createFolder(ctx context.Context, parentID, name string) (DriveItem, error) {
	file, err := d.service.Files.Create(&drive.File{Name: name, MimeType: driveFolderMime, Parents: []string{parentID}}).
		Fields(driveItemFields).SupportsAllDrives(true).Context(ctx).Do()
	if err != nil {
		return DriveItem{}, fmt.Errorf("create drive folder %q: %w", name, err)
	}
	return toDriveItem(file), nil
}

func (d realDrive) upload(ctx context.Context, parentID, name, mimeType string, content io.Reader) (DriveItem, error) {
	file, err := d.service.Files.Create(&drive.File{Name: name, MimeType: mimeType, Parents: []string{parentID}}).
		Media(content, googleapi.ContentType(mimeType), googleapi.ChunkSize(8<<20)).
		Fields(driveItemFields).SupportsAllDrives(true).Context(ctx).Do()
	if err != nil {
		return DriveItem{}, fmt.Errorf("upload %q to drive: %w", name, err)
	}
	return toDriveItem(file), nil
}

// ensureFolder returns the child folder with this exact name, creating it
// when missing, so repeated runs never make duplicate folders.
func ensureFolder(ctx context.Context, api driveAPI, parentID, name string) (DriveItem, error) {
	if item, found, err := api.findChild(ctx, parentID, name, true); err != nil || found {
		return item, err
	}
	return api.createFolder(ctx, parentID, name)
}
