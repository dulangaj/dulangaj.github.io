import { StrictMode } from 'react'
import { prerender } from 'react-dom/static'
import { StaticRouter } from 'react-router-dom'
import App from './App'

export interface RenderResult {
  html: string
}

/* prerender waits for lazy routes (articles) instead of emitting their fallback */
export async function render(url: string): Promise<RenderResult> {
  const { prelude } = await prerender(
    <StrictMode>
      <StaticRouter location={url}>
        <App />
      </StaticRouter>
    </StrictMode>,
  )

  return { html: await new Response(prelude).text() }
}

export { posts } from './data/posts'
export { getPostContent } from './data/postContent'
export { getPostSlug, getPostPath, getPostCanonicalUrl } from './utils/postUrls'
export { photoLocations } from './data/photoLocations'
export { srcSetFor, avifSrcSetFor, dimensionsFor } from './utils/imageVariants'
