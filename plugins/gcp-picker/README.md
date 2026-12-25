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

## Experimental auto-pick

Auto-pick matches the terrain around one manually accepted GCP pick to the
images currently visible in the grid. It runs locally in a browser worker;
images and the model are not uploaded. Automatic device selection attempts to
use a high-performance WebGPU adapter and falls back to WebAssembly on the CPU
if the GPU is unavailable or inference fails. The supported EfficientLoFTR
model runs its incompatible half-precision operations on the CPU. If the GPU
reports that an orientation has no coarse correspondences, the picker moves on
without repeating it on the CPU. CPU and GPU numerical results can differ near
the matching threshold, so this can miss a borderline candidate. Other
operations can also run on the CPU even when WebGPU is active. The processing-device indicator shows the
selected backend. Choose **CPU only** to compare or troubleshoot. Actual WebGPU
availability depends on the WebODM window, browser, graphics driver and model.
This is an experiment, not a trained project-specific detector. It has been
tested on a small number of image pairs from two surveys.

### Repeat-survey site profiles

A site profile stores accepted reference picks, their original reference photos,
and the original GCP file. It reuses the pretrained matcher; it does not train or
save new neural-network weights. The downloaded JSON file may be large and
contains photos and surveyed coordinates. Save and handle it accordingly. The
profile is not automatically updated as you pick: download a new one when you
want to save changes. The ONNX model is separate and must also be selected.

1. Load the survey GCP file and original photos, then review and accept picks for
   each GCP. Choose one to three reference photos per point and select **Save
   site profile from accepted picks**. The selected photo is preferred for the
   currently selected GCP; otherwise accepted references are used in order.
2. In a later survey, load its GCP file and photos, load the saved profile, and
   select the ONNX model. Use **Suggest for selected GCP** or **Suggest for all
   compatible GCPs**. Search respects the distance and missing-GPS filters;
   with no distance limit, every eligible photo may be searched for every GCP.
3. Review, correct, accept or reject suggestions as usual. Existing accepted
   picks are never overwritten, and suggestions are not exported until accepted.

GCP identifiers, the CRS, and all three survey coordinates must match the saved
profile. Changed, renamed, or new GCPs are excluded and require a manual pick.
To update a moved GCP, load the old profile, accept a new reference for the
moved location, and save a new profile. Unchanged references are retained when
there are no new accepted examples for them. Remove or replace old profiles as
appropriate. Reference photos must be JPEG or PNG, have normal EXIF orientation,
be at least 1024 pixels in each dimension, and be at most 64 MB each. Profiles
are limited to 512 MB when loaded. The profile remains in memory until the
picker is closed or another profile is loaded.

Select the compatible `eloftr_outdoor_opt.onnx` model in the model file input.
The model is not included in the plugin. The test model is the outdoor optimized
ONNX conversion at https://huggingface.co/SpatialHub/efficient-loftr-onnx.
The conversion is labeled Apache-2.0, but the original EfficientLoFTR project
currently publishes a different license with organizational registration
requirements: https://github.com/zju3dv/EfficientLoFTR/blob/main/LICENSE.
Check the applicable terms before using it for organizational work.

Load a GCP file and images; select the GCP and manually pick it in one image.
With that reference image open, choose the model and click **Suggest picks for
shown images**. Existing accepted picks are never overwritten. Active grid
filters limit the search; images with rotated EXIF orientation are skipped.
When heading metadata is available, the matcher tries orientations derived from
the reference and candidate headings, as well as 0 and 180 degrees. With
missing or inaccurate headings, enable **Search additional orientations** to
try a 15-degree grid over the full circle. This can take much longer, and no
finite search guarantees a match at every possible heading. The matcher may
skip images where it cannot find enough reliable local correspondences,
including near edges. The status shows the most recent skip reason. A match is
not proof that the target is visible.

If an orientation takes too long, use **Skip current orientation** to move on
without waiting. The matcher restarts on the next orientation and retains other
unfinished images, so model loading can take a few seconds again. Skipped
orientations are not checked and can contain a valid GCP; revisit the image
manually or run matching again if needed. Actual GPU errors still cause the
picker to fall back to the CPU and report the change.

Orange borders indicate unreviewed suggestions. Select **Show only suggestions**
to review them. Use the **Accept** button on a thumbnail without opening the
image, or use **Accept all** to accept all ready suggestions for the selected
GCP, including suggestions hidden by filters. Bulk acceptance is one undoable
operation. Open a thumbnail and use **Accept suggestion** or **Reject
suggestion**, or click the correct location to replace the suggestion with a
manual pick. Only accepted picks are exported or stored in session backups.

By default, correcting a suggested or accepted pick automatically refreshes the
remaining unreviewed suggestions for that GCP using the corrected pick as the
reference. The current GCP's unfinished matching candidates are included if
the correction interrupts an active search. If another GCP is being matched,
the refresh waits for that search to finish. Existing accepted picks are never
replaced. Older suggestions are shown with dashed borders and cannot be accepted
until refreshed; if a refresh cannot find a new match, the old suggestion stays
marked and can still be corrected manually or rejected. Cancel stops matching
and queued refreshes. Choose an accepted reference image and **Refresh
suggestions** to try again. Turn off **Refresh remaining suggestions after
correcting a pick** to avoid automatic processing. Undoing or redoing a
correction marks related suggestions for refresh rather than silently accepting
predictions made from a different reference.
Suggestions are temporary and disappear when images are replaced or the picker
is closed. Cancel stops the current matching operation; completed suggestions
remain available until the session or images change.

The repository's top-level `plugins/` directory holds source code; WebODM does
not discover plugins directly from it. For a source checkout, run `npm install`
in `public` to build. Install the plugin using WebODM's plugin upload, with a
ZIP containing the `gcp-picker` directory and the generated `public/build`
directory. The sample-based
tests use `node --test core.test.js` from `public` and require the provided
files in the repository's ignored `testing/` directory.
After building, `node --test auto-ui.test.cjs site-ui.test.cjs` exercises suggestion controls,
undo, cancellation and refresh races in headless Microsoft Edge. Set
`GCP_TEST_BROWSER` to a different Chromium-compatible executable if needed.
