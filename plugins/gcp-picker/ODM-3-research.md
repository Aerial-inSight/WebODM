# ODM-3 matching prototype

The picker now offers an experimental, review-only same-GCP matching workflow.
It calls the prototype geometry helper and uses a separately selected ONNX
model. It does not save reference profiles. Suggestions are separate from
accepted picks and are never exported without review.

## Initial experiment

On one pair of overlapping images from the supplied survey, an EfficientLoFTR
ONNX model matched full images resized to 640 by 480. An OpenCV homography
projected one existing manual pick to approximately 12 source pixels from the
other manual pick. A second pass over 1024-pixel crops resized to 512 pixels
reduced the measured difference to approximately 3.1 source pixels. This
comparison uses the existing manual picks as reference, not independently
surveyed pixel truth. One pair is not enough to characterize accuracy, false
positives, or performance on repeat surveys.

The tested ONNX conversion is labeled Apache-2.0 by its distributor, while
the original EfficientLoFTR project currently publishes a Project Registration
License with organizational registration requirements. Resolve the provenance
and applicable terms before integrating or redistributing that model.

A separate quick evaluation of Kornia's fixed-size XFeat export on the same
pair, using 256-by-256 full-image inputs and simple nearest-descriptor
matching, produced a prediction about 607 pixels from the manual pick. This
does not establish that XFeat cannot work with a different matching pipeline.

An additional test on a different user-supplied flight revealed that some
neighboring candidates required a 180-degree rotation before matching. The
browser prototype now tries that orientation as a fallback and uses bounded
edge-aware crops. In a browser test, two candidates received suggestions; a
visual inspection showed the intended target in both crops. Their pixel
accuracy has not been measured against independent manual picks.

## Remaining work

Resolve the model license, then evaluate a
representative set of positive, negative,
repeated-marker, rotated, edge-of-frame and later-survey pairs with manually
reviewed ground truth. The proposed `projectMatches` helper needs calibration
and extensive real-data tests; it is not a guarantee of correctness.

Implement portable reference profiles and persistent suggestions if needed.
The profile comparison helper conservatively flags CRS or coordinate changes;
the UI must not silently use old location-specific references for such points.
Preserve manual picks, leave unreviewed suggestions out of exports, and test
session migration and image identity before enabling the feature.
