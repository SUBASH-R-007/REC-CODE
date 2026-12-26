/** The app's link (packages/design): pages load on hover, touch or focus, never for merely being in view. */
//
// From its own entry point, not the barrel: `export … from` is not rewritten
// by optimizePackageImports, and put every client component of the design
// system, about 10 KB, into the first load of every page.
export { Link as default } from "@recx/design/link";
