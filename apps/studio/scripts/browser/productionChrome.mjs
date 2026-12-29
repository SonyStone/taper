/**
 * GitHub's runners have no GPU. Chrome then offers a software WebGPU device, but unless the page is composited by the
 * same software Vulkan it cannot create the canvas image and drops the device moments after Paint starts.
 */
const softwareGraphics = ['--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader'];

/** How the checks of the production build start Chrome. */
export const productionChromeArgs = [
  '--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : softwareGraphics)
];
