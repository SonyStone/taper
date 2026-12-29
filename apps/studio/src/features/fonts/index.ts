// The fonts of the text tool: reading them, setting letters, and where they come from.
export { builtInFonts, createFonts, fontLabel, weightOf, type DeviceFont, type FontChoice, type Fonts } from './createFonts';
export { FontPicker, isFontFile } from './FontPicker';
export { fontKinds, type CatalogueEntry, type FontKind } from './fontCatalogue';
export { inEms, type Face, type LetterOutline, type ShapedCluster } from './shaper';
export { graphemes, setText, widthOfSpace, type SetText, type Typeface } from './typeface';
