/** Adobe brush downloads. Files are hosted by Adobe and are not bundled with the application. */
export const brushExamples = [
  {
    name: 'Spring 2024 Brushes',
    filename: 'Spring-Brushes-2024.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/Spring-Brushes-2024.abr',
    count: 30,
    size: '22 MB',
    description: 'Foliage, colorful marks, fresh inks and textured drawing tools for spring.'
  },
  {
    name: 'Megapack',
    filename: 'megapack.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/megapack.abr',
    count: 465,
    size: '358 MB',
    description: 'A broad collection of pencils, pastels, charcoal, ink, paint, blenders and erasers.'
  },
  {
    name: 'Dry Media',
    filename: 'dry_media.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/dry_media.abr',
    count: 35,
    size: '32 MB',
    description: 'Expressive chalk, pencil and pastel marks with rough, tactile texture.'
  },
  {
    name: 'Gouache',
    filename: 'gouache.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/gouache.abr',
    count: 41,
    size: '29 MB',
    description: 'Painterly, opaque strokes with a mix of wet paint and dry-brush texture.'
  },
  {
    name: 'Halftones',
    filename: 'halftones_and_screentones.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/halftones_and_screentones.abr',
    count: 135,
    size: '75 MB',
    description: 'Pressure-controlled dots and screentones for shading, texture and graphic effects.'
  },
  {
    name: 'Manga Brushes',
    filename: 'manga.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/manga.abr',
    count: 41,
    size: '20 MB',
    description: 'Fine inks, sketching tools and halftone textures for illustrated line work.'
  },
  {
    name: 'Spatter',
    filename: 'spatter_brushes.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/spatter_brushes.abr',
    count: 53,
    size: '28 MB',
    description: 'Scattered droplets, sprays and splashes with pressure-sensitive density.'
  },
  {
    name: 'Watercolor',
    filename: 'watercolor.abr',
    url: 'https://download.adobe.com/pub/adobe/photoshop/brushes/watercolor.abr',
    count: 139,
    size: '83 MB',
    description: 'Layered washes, delicate details and textured watercolor effects.'
  }
] as const;

/** Catalog selection passed to the normal workspace importer. */
export type BrushExample = (typeof brushExamples)[number];
