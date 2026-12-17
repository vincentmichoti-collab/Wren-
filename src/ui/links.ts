// Links to the project's home (see brand.ts). The tag names only the place in the extension the link is on; it
// carries no identifier.
import { BRAND } from './brand';

/** The project's page (`/docs` is the help), tagged with the place that links to it. */
export const websiteUrl = (path: '/' | '/docs', place: 'side-panel' | 'settings' | 'about') =>
  `${BRAND.projectUrl}${path === '/docs' ? '#readme' : ''}?utm_source=wren-extension&utm_medium=${place}`;
