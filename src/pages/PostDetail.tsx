import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { useParams, Link, useLocation } from 'react-router-dom'
import { motion } from 'framer-motion'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { FiArrowLeft, FiExternalLink } from 'react-icons/fi'
import { posts } from '@/data/posts'
import { getPostContent } from '@/data/postContent'
import { Header } from '@/components/layout/Header'
import { Footer } from '@/components/layout/Footer'
import { Tag } from '@/components/ui/Tag'
import { SectionBanner } from '@/components/ui/SectionBanner'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { SiteConfig } from '@/models/SiteConfig'
import { getPostCanonicalUrl, getPostPath, getPostSlug } from '@/utils/postUrls'
import { extractHeadings, ledeOffset, pullQuoteOffset, slugify } from '@/utils/articleMeasure'
import { avifSrcSetFor, dimensionsFor, srcSetFor } from '@/utils/imageVariants'

/* ─── PostDetail ──────────────────────────────────────────────────────────── */
/* Full article page rendered from posts/*.md markdown files, set as an       */
/* inside page: wire dateline, section index, pull quote.                     */

const flattenText = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(flattenText).join('')
    : typeof node === 'string' || typeof node === 'number' ? String(node) : ''

/* history.state survives a reload but the prerendered HTML can't see it, so  */
/* the back link reads it only once hydration is done.                        */
const subscribeNoop = () => () => {}

export function PostDetail() {
  const { slug } = useParams<{ slug: string }>()
  const location = useLocation()
  const post = posts.find((p) => getPostSlug(p.id) === slug)
  const hydrated = useSyncExternalStore(subscribeNoop, () => true, () => false)
  const navigationState = hydrated ? location.state as { backTo?: string, backLabel?: string } | null : null
  const requestedBackTo = navigationState?.backTo ?? '/'
  const backTo = requestedBackTo.startsWith('/') && !requestedBackTo.startsWith('//') ? requestedBackTo : '/'
  const backLabel = navigationState?.backLabel ?? SiteConfig.paper.article.defaultBackLabel

  useEffect(() => { window.scrollTo(0, 0) }, [slug])

  useEffect(() => {
    if (!post) return

    const baseTitle = 'Dulanga Jayawardena | Software Engineer'
    const title = `${post.title} | Dulanga Jayawardena`
    const description = post.excerpt ?? post.title
    const canonical = getPostCanonicalUrl(post.id)

    const descriptionMeta = document.querySelector<HTMLMetaElement>('meta[name="description"]')
    const ogTitleMeta = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')
    const ogDescriptionMeta = document.querySelector<HTMLMetaElement>('meta[property="og:description"]')
    const twitterTitleMeta = document.querySelector<HTMLMetaElement>('meta[name="twitter:title"]')
    const twitterDescriptionMeta = document.querySelector<HTMLMetaElement>('meta[name="twitter:description"]')
    const canonicalLink = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')

    const previous = {
      title: document.title,
      description: descriptionMeta?.content,
      ogTitle: ogTitleMeta?.content,
      ogDescription: ogDescriptionMeta?.content,
      twitterTitle: twitterTitleMeta?.content,
      twitterDescription: twitterDescriptionMeta?.content,
      canonical: canonicalLink?.href,
    }

    document.title = title
    if (descriptionMeta) descriptionMeta.content = description
    if (ogTitleMeta) ogTitleMeta.content = title
    if (ogDescriptionMeta) ogDescriptionMeta.content = description
    if (twitterTitleMeta) twitterTitleMeta.content = title
    if (twitterDescriptionMeta) twitterDescriptionMeta.content = description
    if (canonicalLink) canonicalLink.href = canonical

    return () => {
      document.title = previous.title || baseTitle
      if (descriptionMeta && previous.description) descriptionMeta.content = previous.description
      if (ogTitleMeta && previous.ogTitle) ogTitleMeta.content = previous.ogTitle
      if (ogDescriptionMeta && previous.ogDescription) ogDescriptionMeta.content = previous.ogDescription
      if (twitterTitleMeta && previous.twitterTitle) twitterTitleMeta.content = previous.twitterTitle
      if (twitterDescriptionMeta && previous.twitterDescription) twitterDescriptionMeta.content = previous.twitterDescription
      if (canonicalLink && previous.canonical) canonicalLink.href = previous.canonical
    }
  }, [post])

  if (!post) return <NotFoundPage />

  const body = post.file ? getPostContent(post.file) : null
  const paper = SiteConfig.paper
  const article = paper.article

  const measure = post.readTime ? `${post.readTime} ${article.measure.minutes}` : post.formattedReadTime

  const sections = body ? extractHeadings(body) : []
  const jumpLines = sections.length >= article.index.minHeadings
    ? sections.map((label) => ({ label, id: slugify(label) }))
    : []

  const ledeAt = body ? ledeOffset(body) : null
  const pullQuoteAt = body ? pullQuoteOffset(body) : null
  const datelineDate = new Date(post.date).toLocaleDateString(paper.dateLocale, { day: 'numeric', month: 'long' })

  const components: Components = {
    p({ node, children, ...props }) {
      const isLede = node?.position?.start.offset === ledeAt
      return (
        <p {...props}>
          {isLede && (
            <>
              <span className="dateline">{SiteConfig.location}, {datelineDate}</span>
              <span className="dateline-dash"> {article.dateline.dash} </span>
            </>
          )}
          {children}
        </p>
      )
    },
    h2({ node: _node, children, ...props }) {
      return <h2 id={slugify(flattenText(children))} {...props}>{children}</h2>
    },
    blockquote({ node, className, children, ...props }) {
      const isPullQuote = node?.position?.start.offset === pullQuoteAt
      return (
        <blockquote className={isPullQuote ? 'pull-quote' : className} {...props}>{children}</blockquote>
      )
    },
    img({ node: _node, src, ...props }) {
      const avifSrcSet = avifSrcSetFor(src)
      const dims = dimensionsFor(src)
      const img = (
        <img
          src={src}
          srcSet={srcSetFor(src)}
          sizes="(min-width: 768px) 768px, 100vw"
          width={dims?.width}
          height={dims?.height}
          loading="lazy"
          decoding="async"
          {...props}
        />
      )
      if (!avifSrcSet) return img
      return (
        <picture className="contents">
          <source type="image/avif" srcSet={avifSrcSet} sizes="(min-width: 768px) 768px, 100vw" />
          {img}
        </picture>
      )
    },
  }

  const tagSet = new Set(post.tags)
  const related = [
    ...posts.filter((p) => p.id !== post.id && p.tags.some((t) => tagSet.has(t))),
    ...posts.filter((p) => p.id !== post.id && !p.tags.some((t) => tagSet.has(t))),
  ].slice(0, 3)

  return (
    <>
      <a href="#main-content" className="skip-link">Skip to content</a>
      <Header />

      <main id="main-content" className="pt-24 pb-16 px-6 md:px-12">
        <div className="max-w-3xl mx-auto">

          {/* Back link */}
          <motion.div
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
            className="mb-12"
          >
            <Link
              to={backTo}
              className="inline-flex items-center gap-2 min-h-11 -my-3.5 font-mono text-[11px] tracking-[0.22em] uppercase text-[var(--color-muted)] hover:text-[var(--color-crimson)] transition-colors duration-200"
            >
              <FiArrowLeft size={11} /> {backLabel}
            </Link>
          </motion.div>

          {/* Section banner — shared masthead template */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.5, delay: 0.05 }}
            className="mb-8"
          >
            <SectionBanner
              folio={SiteConfig.paper.articleFolio}
              label={post.category}
              note={post.subtitle}
              bottomRule="single"
            />
          </motion.div>

          {/* Headline */}
          <motion.h1
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.1, ease: [0.22, 1, 0.36, 1] }}
            className="font-display text-balance text-[clamp(2rem,5vw,3.5rem)] leading-[1.08] text-[var(--color-ink)] mb-4"
          >
            {post.title}
          </motion.h1>

          {/* Byline + dateline */}
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.5, delay: 0.13 }}
            className="font-mono text-[10px] tracking-[0.22em] uppercase text-[var(--color-subtle)] mb-8 pb-6 border-b border-[var(--color-ink)]"
          >
            <span className="text-[var(--color-ink)]">{SiteConfig.location}</span>
            <span className="mx-2">—</span>
            By <span className="text-[var(--color-ink)]">{SiteConfig.name}</span>
            <span className="mx-2">·</span>
            {post.formattedDate}
            {measure && (
              <>
                <span className="mx-2">{article.measure.separator}</span>
                {measure}
              </>
            )}
          </motion.p>

          {/* Section index */}
          {jumpLines.length > 0 && (
            <motion.nav
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.16 }}
              aria-label={article.index.heading}
              className="mb-12 border-t border-b border-[var(--color-rule)] py-4"
            >
              <p className="m-0 mb-3 font-mono text-[10px] tracking-[0.28em] uppercase text-[var(--color-muted)]">
                {article.index.heading}
              </p>
              <ul className="m-0 list-none p-0">
                {jumpLines.map((line) => (
                  <li key={line.id}>
                    <a
                      href={`#${line.id}`}
                      onClick={(event) => {
                        event.preventDefault()
                        document.querySelector(`#${line.id}`)?.scrollIntoView({ behavior: 'smooth' })
                      }}
                      className="inline-block py-1 font-serif text-[13px] leading-[1.5] text-[var(--color-muted)] hover:text-[var(--color-crimson)] transition-colors duration-150"
                    >
                      {line.label}
                    </a>
                  </li>
                ))}
              </ul>
            </motion.nav>
          )}

          {/* Hero image */}
          {post.image && (() => {
            const coverAvifSrcSet = avifSrcSetFor(post.image)
            const coverDims = dimensionsFor(post.image)
            return (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.7, delay: 0.15, ease: [0.22, 1, 0.36, 1] }}
                className="relative overflow-hidden aspect-[16/9] bg-[var(--color-rule)] mb-12"
              >
                <picture className="contents">
                  {coverAvifSrcSet && (
                    <source type="image/avif" srcSet={coverAvifSrcSet} sizes="(min-width: 768px) 768px, 100vw" />
                  )}
                  <img
                    src={post.image}
                    srcSet={srcSetFor(post.image)}
                    sizes="(min-width: 768px) 768px, 100vw"
                    width={coverDims?.width}
                    height={coverDims?.height}
                    alt={post.title}
                    className="w-full h-full object-cover"
                    loading="eager"
                    decoding="async"
                    fetchPriority="high"
                  />
                </picture>
              </motion.div>
            )
          })()}

          {/* Article body — full markdown */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="post-body"
          >
            {body ? (
              <>
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
                  {body}
                </ReactMarkdown>
                {/* End-of-article tombstone — decorative, hidden from readers/scrapers */}
                <p aria-hidden="true" className="mt-8 text-center font-display text-[18px] text-[var(--color-crimson)]" style={{ textAlign: 'center' }}>
                  {SiteConfig.paper.fleuron}
                </p>
              </>
            ) : (
              /* Fallback: excerpt as pull quote when no markdown file */
              <p className="font-body text-[17px] leading-[1.85] text-[var(--color-ink)] border-l-2 border-[var(--color-crimson)] pl-6">
                {post.excerpt}
              </p>
            )}
          </motion.div>

          {/* Tags */}
          {post.tags.length > 0 && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.3 }}
              className="flex flex-wrap gap-2 mt-12 pt-8 border-t border-[var(--color-rule)]"
            >
              {post.tags.map((tag) => <Tag key={tag} label={tag} />)}
            </motion.div>
          )}

          {/* External link CTA */}
          {post.link && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.35 }}
              className="mt-8 pt-8 border-t border-[var(--color-rule)]"
            >
              <a
                href={post.link}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-3 font-mono text-[13px] tracking-wide text-[var(--color-crimson)] hover:gap-4 transition-all duration-200"
              >
                {SiteConfig.paper.article.externalCta} <FiExternalLink size={13} />
              </a>
            </motion.div>
          )}

          {/* Related posts — internal links for crawl equity and reader flow */}
          {related.length > 0 && (
            <motion.nav
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.4 }}
              aria-label="Related writing"
              className="mt-16 pt-8 border-t border-[var(--color-rule)]"
            >
              <h2 className="font-mono text-[10px] tracking-[0.28em] uppercase text-[var(--color-muted)] mb-6">
                {SiteConfig.paper.article.relatedHeading}
              </h2>
              <ul className="space-y-4">
                {related.map((r) => (
                  <li key={r.id}>
                    <Link
                      to={getPostPath(r.id)}
                      className="group block"
                    >
                      <span className="font-mono text-[10px] tracking-[0.28em] uppercase text-[var(--color-crimson)]">
                        {r.category}
                      </span>
                      <span className="block font-display text-[20px] leading-snug text-[var(--color-ink)] group-hover:text-[var(--color-crimson)] transition-colors duration-200">
                        {r.title}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </motion.nav>
          )}

        </div>
      </main>

      <Footer />
    </>
  )
}
