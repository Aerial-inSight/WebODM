# GCP Picker (experimental)

Select a survey GCP file whose first line is a PROJ definition followed by
`name X Y Z` rows, then select JPEG images. Select a point on the map or in the
list. By default, image thumbnails are ranked by an estimated camera coverage,
then straight-line distance, left to right and top to bottom. Select one to open
it for picking. Choose "Distance only" to use the original distance ordering.
For near-nadir images with DJI relative altitude, gimbal pitch and 35 mm
equivalent focal length, the estimate uses an inflated circular ground radius.
Relative altitude is measured from takeoff, not necessarily the GCP's terrain;
tilt, terrain, GPS errors and camera calibration may invalidate the estimate.
Images near the estimate rank first, then geotagged images without sufficient
metadata, then images outside the estimate, then images without GPS. No image is
excluded by this ranking. Check all relevant images; the labels do not prove
visibility or non-visibility. Oblique or incomplete metadata uses distance only.
The optional radius filter does not establish whether a point is visible.
Images without GPS can remain in the list. Click a target to save its observation;
click again to replace it. Use the left and right arrow keys to navigate the
shown images, then download `gcp_list.txt`. Selecting a GCP opens the first
visible ranked image. If no images match the current filters, the picking window
is cleared until an image is available. Use [ and ] for the previous and next
GCP, Delete to remove the current pick, and G to focus the thumbnail grid.
Shortcuts do not intercept typing or map controls.
An accepted pick gives its image thumbnail a green border for the selected GCP.
Use "Show only images with picks for this GCP" to review its marked images.
This combines with the distance and missing-GPS filters; the currently open
image can remain visible in the picker even if excluded from the grid.
Alternatively choose "Hide images already picked for this GCP" to work through
unpicked images. The two pick filters are mutually exclusive. Arrow navigation
can advance from an image that disappears when it is picked. The thumbnail-size
slider adjusts the grid without affecting image coordinates.
GCPs with accepted picks are green on the map; a red outline marks the selected
GCP. Removing the last accepted pick returns its marker to blue.

For the selected GCP, picked thumbnails show a tightly zoomed 32-by-32
source-pixel crop centered on the observation. Select "Show only images with
picks" to review these crops in the grid. Reselect missing source images after
reopening a session; unloaded picked images appear as unavailable placeholders
in the picked-only view. The distance and missing-GPS filters still apply. Undo
and redo cover the last 100 pick
edits, removals, or imports across GCPs (an import is one operation). Use the
buttons or Ctrl+Z / Ctrl+Y (Cmd+Z / Cmd+Shift+Z on macOS). History is kept only
while the picker is open and resets on reopening or replacing a session; the
resulting observations continue to be automatically saved.

The export preserves each source X, Y and Z string and CRS line. Elevation units
are not converted; use the input's intended vertical units. EXIF-rotated images
are blocked from picking until pixel coordinates can be handled correctly.
Use the mouse wheel to zoom toward the pointer and drag to pan. A click without
dragging marks a point; the Fit button resets the zoom.
Names and image filenames must be unique and contain no whitespace. Sessions
are automatically stored in this browser profile on this computer, and restored
when reopening the picker. Anyone using that profile can access the saved data.
Image files are not stored: reselect the originals after reopening. Previously
selected files with matching names must also have the same size and modified
time; changing both can still evade this check, so it is not a content hash.
Picks for missing images remain in the session and in GCP exports. Download a
JSON session backup for safekeeping or moving between browser profiles.
If another window changes the saved session, automatic saving is paused in
this window to avoid overwriting it; download a backup before continuing.

To import an existing GCP output, first load the original survey GCP file, then
choose the observation file under "Import existing GCP picks". Its CRS must
match and each row must include a GCP name. Observations are matched by exact
GCP name and filename. Existing picks for the same pair are replaced only
after confirmation; coordinate differences are reported, and exports retain
the original survey coordinates. Observation files have no image identity
metadata: the user must verify matching files before relying on imported picks.

OpenStreetMap
tile requests disclose the displayed map area to OpenStreetMap or Esri,
depending on the selected basemap.
The picker does not block navigation or closing the application. If automatic
saving fails, download a backup before leaving; keep a GCP export as well.

The repository's top-level `plugins/` directory holds source code; WebODM does
not discover plugins directly from it. For a source checkout, run `npm install`
in `public` to build. Install the plugin using WebODM's plugin upload, with a
ZIP containing the `gcp-picker` directory and the generated `public/build`
directory. The sample-based
tests use `node --test core.test.js` from `public` and require the provided
files in the repository's ignored `testing/` directory.
