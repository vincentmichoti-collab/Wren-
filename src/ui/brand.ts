// The product's name and the addresses it links to, in one place. Wren is built on Nanobrowser (Apache-2.0); until
// Wren has a site and a store listing of its own, its links point at the project it is built on, and the features that
// need a listing (the store rating card, the uninstall survey) stay off.

export const BRAND = {
  name: 'Wren',
  tagline: 'An AI agent for your browser',
  /** Where "website" and "help" links go. Change this when Wren has a home of its own. */
  projectUrl: 'https://github.com/nanobrowser/nanobrowser',
  /** The privacy notice the Privacy card links to. */
  privacyUrl: 'https://github.com/nanobrowser/nanobrowser/blob/HEAD/PRIVACY.md',
  /** The project Wren is built on, credited in Settings → About. */
  upstream: { name: 'Nanobrowser', url: 'https://github.com/nanobrowser/nanobrowser' },
  /** A store listing to rate on; while there is none, the rating card never shows. */
  storeListed: false,
  /** A survey Chrome opens after the extension is removed; empty for none. */
  uninstallSurvey: '',
  /**
   * The HTTPS address of Wren's OAuth Client ID Metadata Document, for connector sign-in on servers that support them
   * (preferred to dynamic registration). It must list the extension's https://<id>.chromiumapp.org/oauth redirect, so
   * it needs a fixed extension ID; empty until Wren publishes one, and registration is used.
   */
  oauthClientMetadataUrl: '' as string,
  /**
   * Wren's own Google OAuth client ID (a Web application client whose authorized redirect URI is
   * https://<extension id>.chromiumapp.org/google). With it, Google Workspace is one "Sign in with Google" click for
   * every user, as in Claude's connectors; empty until the publisher creates it, and each user brings their own.
   */
  googleClientId: '' as string,
} as const;
