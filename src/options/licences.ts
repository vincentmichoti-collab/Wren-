// The open-source packages the extension ships (Settings → About): every runtime dependency of package.json, with its
// licence. A unit test keeps this list in step with package.json.
export const LICENCES: Array<{ name: string; licence: string; url: string }> = [
  { name: '@fontsource-variable/inter', licence: 'OFL-1.1', url: 'https://github.com/fontsource/font-files' },
  { name: '@fontsource-variable/jetbrains-mono', licence: 'OFL-1.1', url: 'https://github.com/fontsource/font-files' },
  { name: '@fontsource-variable/source-serif-4', licence: 'OFL-1.1', url: 'https://github.com/fontsource/font-files' },
  { name: '@modelcontextprotocol/sdk', licence: 'MIT', url: 'https://github.com/modelcontextprotocol/typescript-sdk' },
  { name: '@ai-sdk/amazon-bedrock', licence: 'Apache-2.0', url: 'https://github.com/vercel/ai' },
  { name: '@ai-sdk/anthropic', licence: 'Apache-2.0', url: 'https://github.com/vercel/ai' },
  { name: '@ai-sdk/google', licence: 'Apache-2.0', url: 'https://github.com/vercel/ai' },
  { name: '@ai-sdk/openai', licence: 'Apache-2.0', url: 'https://github.com/vercel/ai' },
  { name: '@radix-ui/react-dialog', licence: 'MIT', url: 'https://github.com/radix-ui/primitives' },
  { name: 'ai', licence: 'Apache-2.0', url: 'https://github.com/vercel/ai' },
  { name: 'aws4fetch', licence: 'MIT', url: 'https://github.com/mhart/aws4fetch' },
  { name: 'fflate', licence: 'MIT', url: 'https://github.com/101arrowz/fflate' },
  { name: 'idb', licence: 'ISC', url: 'https://github.com/jakearchibald/idb' },
  { name: 'puppeteer-core', licence: 'Apache-2.0', url: 'https://github.com/puppeteer/puppeteer' },
  { name: 'react', licence: 'MIT', url: 'https://github.com/facebook/react' },
  { name: 'react-dom', licence: 'MIT', url: 'https://github.com/facebook/react' },
  { name: 'react-markdown', licence: 'MIT', url: 'https://github.com/remarkjs/react-markdown' },
  { name: 'rehype-sanitize', licence: 'MIT', url: 'https://github.com/rehypejs/rehype-sanitize' },
  { name: 'remark-gfm', licence: 'MIT', url: 'https://github.com/remarkjs/remark-gfm' },
  { name: 'zod', licence: 'MIT', url: 'https://github.com/colinhacks/zod' },
];
