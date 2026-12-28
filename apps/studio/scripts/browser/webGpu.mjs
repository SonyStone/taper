/**
 * Chrome's switches for WebGPU on the machine's own graphics card, headless too. On Linux Chrome otherwise falls back
 * to drawing on the processor without a word, which is slow and rounds unlike any device.
 */
export const webGpuSwitches = [
  '--enable-unsafe-webgpu',
  ...({ darwin: ['--use-angle=metal'], linux: ['--enable-features=Vulkan', '--use-angle=vulkan'] }[process.platform] ?? [])
];
