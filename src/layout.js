// Where things stand in the hall. tools/blender/build_assets.py uses the same numbers.
export const PITCH = 1.76; // lane centre to lane centre
export const LANES = [-4, -3, -2, -1, 0, 1, 2, 3, 4]; // 0 is ours
export const OTHERS = LANES.filter((l) => l !== 0);
export const HALL = { x: 9.6, back: 12, mask: -17.62, ceiling: 4.8, approach: 4.7 };
/** Score screens: one over the foul line, one above the pins. Centre, size. */
export const SCREENS = [{ y: 3.06, z: -1.964, w: 1.32, h: 0.72 }, { y: 1.895, z: -17.505, w: 1.5, h: 0.844 }];
export const laneNumber = (lane) => lane + 5;
