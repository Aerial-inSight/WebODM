# Preflight Check (experimental)

This plugin adds an advisory **Preflight check** to the WebODM new-task panel.
Select your images and optional control files as usual, then choose **Run
preflight**. The check reports its progress and can be cancelled. It never
changes the files, the task, or the processing settings, and does not block
starting a task.

The results summarize selected image metadata, available GPS, camera and
dimensions, potential GPS outliers and large jumps between timestamped photos.
You can filter the image list and inspect an image locally. A GPS position plot
or jump is not proof of image overlap or a gap; multiple flight areas and long
repositioning moves may be intentional. WebODM's existing map displays image
positions above the task settings.

Control-file checks recognize WebODM observation rows `X Y Z imageX imageY
imageName [pointName] [additional fields]`. They check numeric fields, repeated
observations, inconsistent named-point coordinates, references to selected
effective upload filenames, and image pixel bounds when dimensions are known.
`geo.txt` and `image_groups.txt` are recognized as sidecars, but their contents
are not validated. The CRS header is checked syntactically, not resolved or
verified. Always independently verify horizontal units, vertical units and
vertical datum; a horizontal CRS alone does not establish the elevation
reference. Observations without a name are grouped by their numeric X/Y/Z.

The NOAA GEOID18 lookup sends the average image GPS position to NOAA via an
authenticated fixed-origin proxy. A suggested GPS Z offset is the negative of
the signed geoid height. The control next to `gps-z-offset` in the options
dialog applies the value only after confirming the height references; saving
the options is still required. WebODM's image map must have finished loading
GPS metadata for this control. A single value is an approximation across a
site, and GEOID18 expects compatible NAD83(2011) ellipsoid heights. Verify the
output datum for the region and avoid a second vertical transformation.
Fully restart WebODM after installing or replacing the plugin so its Python
lookup endpoint is loaded.

The preflight elevation check compares the median paired camera altitude minus
takeoff-relative altitude and geoid height to the range of unique control
coordinates. Confirm the GCP vertical units and references explicitly. The
estimate is for the takeoff reference, not terrain beneath each image. The
warning tolerance is configurable; terrain relief and altitude errors can cause
differences. Agreement does not prove the data are accurate.

File checks read image headers and metadata rather than fully decoding every
image, so they cannot rule out all damaged or unreadable imagery. Missing GPS,
camera metadata, or a control file may be intentional. Video frames are not
inspected. The optional exact duplicate check reads one image at a time and
skips files over 128 MiB or files the browser cannot hash; it requires browser
Web Crypto. A cancelled read may finish before the check stops. Changes in the
selected file set invalidate old results.

For a source checkout, run `npm install` and `npm run build` in `public`, then
install a ZIP containing the `preflight-check` directory and generated
`public/build` directory through WebODM's plugin interface. The plugin requires
the new-task panel's plugin hook and is advisory; it does not require modifying
WebODM core. The separate fix in `app/static/app/js/classes/Gcp.js` improves
WebODM's built-in warning and takes effect when WebODM itself is rebuilt.

From the repository root, `python plugins/preflight-check/package.py` creates
`plugins/releases/preflight-check-<version>.zip` after the frontend is built.
It refuses to replace an existing archive; pass a different output path when
creating another test package.

Run `node --test core.test.js scan.test.js geoid.test.js webodm-gcp.test.js` from `public`.
After building, `node --test browser.test.cjs` tests the hook, preview,
file changes and cancellation using an installed WebODM frontend bundle and
Microsoft Edge. Set `WEBODM_MAIN_BUNDLE` and `PREFLIGHT_TEST_BROWSER` when those
are in different locations. The browser test is skipped if no app bundle is
available.
