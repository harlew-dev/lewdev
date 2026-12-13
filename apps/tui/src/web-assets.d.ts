/** Present only in the compiled binary; see scripts/build.ts. */
declare module "lewdev-web-assets" {
  const assets: { js: string; css: string };
  export default assets;
}
