// SWC options shared by the Lambda bundles (rolldown.config.mjs) and the tests (vitest.config.mts).
// SWC, not oxc/esbuild, compiles the TypeScript because Nest's constructor injection needs
// `emitDecoratorMetadata`. Modules stay ES so the bundler can tree-shake; it emits CommonJS.
// See https://docs.nestjs.com/recipes/swc
export const swcOptions = {
  module: { type: 'es6' },
  jsc: {
    target: 'es2023',
    parser: { syntax: 'typescript', decorators: true },
    transform: { legacyDecorator: true, decoratorMetadata: true },
    // Keep class names intact for Nest's DI tokens and error messages.
    keepClassNames: true,
  },
};
