// Text a screen reader says and the eye does not need: the screen shows a dot,
// an icon or a tooltip in its place.
export const hiddenText = { position: "absolute", width: "1px", height: "1px", m: "-1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" } as const;
