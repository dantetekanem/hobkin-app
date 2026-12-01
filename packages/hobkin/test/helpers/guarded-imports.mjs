import { plugin } from 'bun';

/** Substitute or refuse matching files before Bun evaluates any code from them. Only for isolated test files. */
export function guardImports(filter, substitute) {
  return plugin({
    name: 'isolated-test-imports',
    setup(build) {
      build.onLoad({ filter }, ({ path }) => {
        const contents = substitute(path);
        if (typeof contents !== 'string') throw Error(`Forbidden real import: ${path}`);
        return { contents, loader: 'js' };
      });
    },
  });
}
