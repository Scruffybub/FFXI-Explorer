/**
 * Where you are in the 3D view and which way you face, for the corner map
 * (components/CornerMap, map maker stage 4, 2026-12-08). Written every frame
 * by ZoneViewer's PoseReporter, read by the map on its own timer: a plain
 * object, not React state, as it changes every frame.
 *
 * Zone (raw DAT) coordinates, as the map maker draws in: the scene is the
 * zone turned over about X, so zone (x, z) = scene (x, -z). dirX/dirZ is the
 * facing in the same plane, unit length: the walking body's facing in walk
 * mode, else where the camera looks.
 */
export const viewPose = { x: 0, z: 0, dirX: 0, dirZ: 1, walking: false, valid: false }
