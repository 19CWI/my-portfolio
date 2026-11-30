// Used by the Nest CLI (`nest build <app>`) for every app in apps/.
// Bundles ALL dependencies into a single dist/apps/<app>/main.js so each Lambda ships one small
// file with fast cold starts. Based on https://docs.nestjs.com/faq/serverless.
//
// Note: CDK's NodejsFunction (esbuild) is intentionally NOT used: esbuild does not support
// `emitDecoratorMetadata`, which Nest's constructor injection relies on.
// Nest CLI 12 marks the webpack builder deprecated in favour of rspack (see ROADMAP.md).

module.exports = (options, webpack) => {
  // Optional Nest peer deps that are lazily required; ignore them when not installed.
  const lazyImports = [
    '@nestjs/microservices',
    '@nestjs/microservices/microservices-module',
    '@nestjs/microservices/microservices-module.js',
    '@nestjs/websockets/socket-module',
    '@nestjs/websockets/socket-module.js',
    'class-validator',
    'class-transformer',
    'class-transformer/storage',
  ];

  return {
    ...options,
    externals: [],
    output: {
      ...options.output,
      libraryTarget: 'commonjs2',
    },
    optimization: {
      ...options.optimization,
      // Keep class names intact for Nest's DI/debugging.
      minimize: false,
    },
    plugins: [
      ...options.plugins,
      // AWS SDK uses dynamic imports; emit one file instead of numbered chunks.
      new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 }),
      new webpack.IgnorePlugin({
        checkResource(resource) {
          if (!lazyImports.includes(resource)) return false;
          try {
            require.resolve(resource);
            return false;
          } catch {
            return true;
          }
        },
      }),
    ],
  };
};
