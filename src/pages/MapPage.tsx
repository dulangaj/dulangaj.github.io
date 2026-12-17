/**
 * MapPage.tsx
 *
 * Full-screen interactive world map showing all photos pinned to their
 * real-world locations.  Powered by react-leaflet with CartoDB tiles that
 * switch between light and dark to match the site theme.
 *
 * Markers:   circular photo thumbnails with a crimson brand ring.
 * Clusters:  count badge that groups nearby pins (react-leaflet-cluster).
 * Selection: clicking a pin opens a responsive detail view with the full
 *            photo, metadata, and related article links.
 */

import { memo, useState, useCallback, useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { MapContainer, TileLayer, Marker, useMap, useMapEvents } from 'react-leaflet'
import MarkerClusterGroup from 'react-leaflet-cluster'
import { motion, AnimatePresence, useDragControls, type PanInfo } from 'framer-motion'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { FiMapPin, FiCalendar, FiBookOpen, FiX, FiCamera, FiArrowUpRight, FiChevronLeft, FiChevronRight } from 'react-icons/fi'
import { useTheme } from '@/hooks/useTheme'
import { EditionToggle } from '@/components/ui/EditionToggle'
import { SiteNav } from '@/components/layout/SiteNav'
import { SectionBanner } from '@/components/ui/SectionBanner'
import { SiteConfig } from '@/models/SiteConfig'
import { photoLocations, type PhotoLocation } from '@/data/photoLocations'
import { getPostPath } from '@/utils/postUrls'
import { avifSrcSetFor, dimensionsFor, srcSetFor } from '@/utils/imageVariants'

const mapPaper = SiteConfig.paper.map

/* ─── Tile layers ────────────────────────────────────────────────────────── */

const cartoKey = import.meta.env.VITE_CARTO_KEY
const withKey = (url: string) => (cartoKey ? `${url}?key=${cartoKey}` : url)
const TILES = { light: withKey(mapPaper.tiles.light), dark: withKey(mapPaper.tiles.dark) }

const SPIDER_LEG_STYLES = {
  light: {
    color: '#a8a8a4',
    opacity: 0.45,
    weight: 1.25,
  },
  dark: {
    color: '#9b938a',
    opacity: 0.55,
    weight: 1.25,
  },
} as const

function ThemeAwareTiles() {
  const { isDark } = useTheme()
  const url = isDark ? TILES.dark : TILES.light
  return (
    <TileLayer
      key={url}
      url={url}
      attribution={mapPaper.tiles.attribution}
      minZoom={2}
      maxZoom={5}
      maxNativeZoom={5}
      noWrap={false}
    />
  )
}

/* ─── Zoom controls positioned below the header ─────────────────────────── */

function ZoomControls() {
  const map = useMap()
  useEffect(() => {
    const ctrl = L.control.zoom({ position: 'bottomright' })
    ctrl.addTo(map)
    return () => { ctrl.remove() }
  }, [map])
  return null
}

/** While the photo card is open, hand the arrow keys to the card (cluster
 *  paging) by disabling Leaflet's built-in keyboard pan — otherwise a focused
 *  map would both pan AND page on the same keypress. Re-enabled on close. */
function MapKeyboardControl({ paused }: { paused: boolean }) {
  const map = useMap()

  useEffect(() => {
    if (paused) {
      map.keyboard.disable()
    } else {
      map.keyboard.enable()
    }

    return () => { map.keyboard.enable() }
  }, [paused, map])

  return null
}

function ResponsiveMinZoom() {
  const map = useMap()

  useEffect(() => {
    const updateMinZoom = () => {
      const width = map.getSize().x
      const rawMinZoom = Math.log2(width / WORLD_TILE_SIZE)
      const nextMinZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, Math.ceil(rawMinZoom)),
      )

      map.setMinZoom(nextMinZoom)

      if (map.getZoom() < nextMinZoom) {
        map.setZoom(nextMinZoom)
      }
    }

    updateMinZoom()
    map.on('resize', updateMinZoom)

    return () => {
      map.off('resize', updateMinZoom)
    }
  }, [map])

  return null
}

function EnsureFreshMapLayout({ onReady }: { onReady: () => void }) {
  const map = useMap()

  useEffect(() => {
    let frameId = 0
    let timeoutId = 0

    const refreshLayout = () => {
      map.invalidateSize(false)
      map.fire('resize')
    }

    refreshLayout()
    frameId = window.requestAnimationFrame(refreshLayout)
    timeoutId = window.setTimeout(() => {
      refreshLayout()
      onReady()
    }, 120)

    return () => {
      window.cancelAnimationFrame(frameId)
      window.clearTimeout(timeoutId)
    }
  }, [map, onReady])

  return null
}
/* ─── Map state in URL ───────────────────────────────────────────────────── */

// Leaflet uses Web Mercator, so the visual midpoint is slightly north of the
// arithmetic latitude average between Colombo and Hong Kong.
const DEFAULT_CENTER: [number, number] = [14.7876, 97.0344]
const DEFAULT_ZOOM = 4
const MIN_ZOOM = 2
const MAX_ZOOM = 5
const MAX_LATITUDE = 85.05112878
const WORLD_BOUNDS: L.LatLngBoundsExpression = [
  [-MAX_LATITUDE, -200],
  [MAX_LATITUDE, 200],
]
const WORLD_TILE_SIZE = 256

function clampLatitude(value: number): number {
  return Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, value))
}

function normalizeLongitude(value: number): number {
  return ((((value + 180) % 360) + 360) % 360) - 180
}

interface MapViewport {
  lat: number
  lng: number
  zoom: number
}

function parseCoordinate(value: string | null, fallback: number): number {
  if (value === null) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function parseZoom(value: string | null, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, parsed))
}

function isFilterId(value: string | null): value is FilterId {
  return value === 'all' || value === 'linked'
}

function initialPhotoFromId(id: string | null): PhotoLocation | null {
  if (!id) return null
  return photoLocations.find((photo) => photo.id === id) ?? null
}

function MapViewportSync({
  onViewportChange,
}: {
  onViewportChange: (viewport: MapViewport) => void
}) {
  const updateViewport = useCallback((map: L.Map) => {
    const center = map.getCenter()
    onViewportChange({
      lat: clampLatitude(center.lat),
      lng: normalizeLongitude(center.lng),
      zoom: map.getZoom(),
    })
  }, [onViewportChange])

  const map = useMapEvents({
    moveend() {
      updateViewport(map)
    },
    zoomend() {
      updateViewport(map)
    },
  })

  useEffect(() => {
    updateViewport(map)
  }, [map, updateViewport])

  return null
}

/* ─── Custom photo pin marker icon ──────────────────────────────────────── */

/** Escape a string for safe inclusion in an HTML attribute (used in Leaflet
 *  divIcon HTML strings, which are interpolated raw into the DOM). */
function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

class PhotoIconFactory {
  private readonly cache = new Map<string, L.DivIcon>()

  get(photo: PhotoLocation): L.DivIcon {
    const cacheKey = `${photo.id}:${photo.thumbnail}`
    const cached = this.cache.get(cacheKey)

    if (cached) return cached

    const size = 56
    const border = 2.5
    const icon = L.divIcon({
      html: `<div class="map-photo-pin" style="width:${size}px;height:${size}px;border-width:${border}px"><img src="${photo.thumbnail}" alt="${escapeHtmlAttr(photo.alt)}" loading="lazy" decoding="async" /></div>`,
      className: '',
      iconSize:   [size, size],
      iconAnchor: [size / 2, size / 2],
    })

    this.cache.set(cacheKey, icon)
    return icon
  }
}

const photoIconFactory = new PhotoIconFactory()

/* ─── Custom cluster icon ────────────────────────────────────────────────── */
/* Shows the most-recent photo in the cluster as a circular thumbnail,       */
/* with a small crimson count badge at the bottom-right — Apple Photos style.*/
/* Photo data is stamped onto each L.Marker via a ref callback (commit phase)*/
/* so it is guaranteed present when addLayer triggers icon creation.         */

interface PhotoMarker extends L.Marker {
  __photo?: PhotoLocation
  _spiderLeg?: L.Polyline
}

interface MarkerClusterLike {
  getChildCount: () => number
  getAllChildMarkers: () => PhotoMarker[]
  spiderfy: () => void
  _icon?: HTMLElement | null
}

interface MarkerClusterGroupWithSpider extends L.FeatureGroup {
  _spiderfied?: MarkerClusterLike | null
  unspiderfy: () => void
}

interface MarkerClusterClickEvent {
  layer?: MarkerClusterLike
}

interface MarkerClusterSpiderfyEvent {
  cluster: MarkerClusterLike
}

interface PhotoSelectionContext {
  photo: PhotoLocation
  clusterPhotos: PhotoLocation[]
}

function spiderfyShapePositions(count: number, center: L.Point): L.Point[] {
  const twoPi = Math.PI * 2

  if (count < 9) {
    const circumference = 50 * (2 + count)
    const legLength = Math.max(circumference / twoPi, 44)
    const angleStep = twoPi / count

    return Array.from({ length: count }, (_, index) => {
      const angle = index * angleStep
      return new L.Point(
        center.x + legLength * Math.cos(angle),
        center.y + legLength * Math.sin(angle),
      ).round()
    })
  }

  const res: L.Point[] = new Array(count)
  let legLength = 22
  let angle = 0

  for (let index = count - 1; index >= 0; index -= 1) {
    angle += 56 / legLength + index * 0.0005
    res[index] = new L.Point(
      center.x + legLength * Math.cos(angle),
      center.y + legLength * Math.sin(angle),
    ).round()
    legLength += twoPi * 5 / angle
  }

  return res
}

function mostRecentPhoto(markers: PhotoMarker[]): PhotoLocation | null {
  let latest: PhotoLocation | null = null

  for (const marker of markers) {
    const photo = marker.__photo
    if (!photo) continue
    if (!latest || photo.date > latest.date) {
      latest = photo
    }
  }

  return latest
}

function photosFromMarkers(markers: PhotoMarker[]): PhotoLocation[] {
  return markers.flatMap((marker) => marker.__photo ? [marker.__photo] : [])
}

class ClusterIconFactory {
  private readonly cache = new Map<string, L.DivIcon>()

  get(count: number, photo: PhotoLocation | null): L.DivIcon {
    const key = photo
      ? `${photo.id}:${photo.thumbnail}:${count}`
      : `fallback:${count}`
    const cached = this.cache.get(key)

    if (cached) return cached

    const size = 60  // same visual weight as individual pins
    const icon = photo
      ? this.createPhotoClusterIcon(count, photo, size)
      : this.createFallbackClusterIcon(count, size)

    this.cache.set(key, icon)
    return icon
  }

  private createFallbackClusterIcon(count: number, size: number): L.DivIcon {
    return L.divIcon({
      html: `<div class="map-cluster-pin map-cluster-pin--fallback" style="width:${size}px;height:${size}px"><span>${count}</span></div>`,
      className: '',
      iconSize:   [size + 10, size + 10],
      iconAnchor: [(size + 10) / 2, (size + 10) / 2],
    })
  }

  private createPhotoClusterIcon(count: number, photo: PhotoLocation, size: number): L.DivIcon {
    const outer = size + 10
    return L.divIcon({
      html: `
      <div class="map-cluster-wrap" style="width:${outer}px;height:${outer}px">
        <div class="map-cluster-photo" style="width:${size}px;height:${size}px">
          <img src="${photo.thumbnail}" alt="${escapeHtmlAttr(photo.alt)}" loading="lazy" decoding="async" />
        </div>
        <div class="map-cluster-badge">${count}</div>
      </div>`,
      className: '',
      iconSize:   [outer, outer],
      iconAnchor: [outer / 2, outer / 2],
    })
  }
}

const clusterIconFactory = new ClusterIconFactory()

function createClusterIcon(cluster: MarkerClusterLike) {
  const count = cluster.getChildCount()
  const top = mostRecentPhoto(cluster.getAllChildMarkers())
  return clusterIconFactory.get(count, top)
}

/* ─── Date formatting ────────────────────────────────────────────────────── */

function formatDate(iso: string): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleDateString(SiteConfig.paper.dateLocale, {
      year:  'numeric',
      month: 'long',
    })
  } catch {
    return iso
  }
}

/* ─── Category label ─────────────────────────────────────────────────────── */


const FILTER_OPTIONS = [
  { id: 'all', label: mapPaper.filters.all },
  { id: 'linked', label: mapPaper.filters.linked },
] as const

type FilterId = typeof FILTER_OPTIONS[number]['id']
const SPIDER_LEG_FADE_MS = 120
const PHOTO_SWIPE_THRESHOLD = 20
const PHOTO_SWIPE_VELOCITY = 200

const PhotoMarkerClusters = memo(function PhotoMarkerClusters({
  photos,
  onMarkerClick,
}: {
  photos: PhotoLocation[]
  onMarkerClick: (selection: PhotoSelectionContext) => void
}) {
  const { isDark } = useTheme()
  const map = useMap()
  const clusterGroupRef = useRef<MarkerClusterGroupWithSpider | null>(null)
  const collapseTimeoutRef = useRef<number | null>(null)
  const spiderLegPolylineOptions = isDark ? SPIDER_LEG_STYLES.dark : SPIDER_LEG_STYLES.light

  const beginSpiderCollapseVisual = useCallback((cluster: MarkerClusterLike | null | undefined) => {
    if (!cluster) return

    cluster._icon?.classList.remove('map-cluster-icon--spiderfied')
    cluster.getAllChildMarkers().forEach((marker) => {
      marker._spiderLeg?.setStyle({ opacity: 0 })
    })
  }, [])

  useEffect(() => {
    const clusterGroup = clusterGroupRef.current
    if (!clusterGroup) return

    const setSpiderfiedState = (cluster: MarkerClusterLike, spiderfied: boolean) => {
      cluster._icon?.classList.toggle('map-cluster-icon--spiderfied', spiderfied)
    }

    const handleSpiderfied = (event: L.LeafletEvent) => {
      const clusterEvent = event as L.LeafletEvent & MarkerClusterSpiderfyEvent
      setSpiderfiedState(clusterEvent.cluster, true)
    }

    const handleUnspiderfied = (event: L.LeafletEvent) => {
      const clusterEvent = event as L.LeafletEvent & MarkerClusterSpiderfyEvent
      setSpiderfiedState(clusterEvent.cluster, false)
    }

    clusterGroup.on('spiderfied', handleSpiderfied)
    clusterGroup.on('unspiderfied', handleUnspiderfied)

    return () => {
      if (collapseTimeoutRef.current !== null) {
        window.clearTimeout(collapseTimeoutRef.current)
      }
      clusterGroup.off('spiderfied', handleSpiderfied)
      clusterGroup.off('unspiderfied', handleUnspiderfied)
      const spiderfied = clusterGroup._spiderfied
      if (spiderfied) setSpiderfiedState(spiderfied, false)
    }
  }, [])

  useEffect(() => {
    const handleMapCollapseVisual = () => {
      beginSpiderCollapseVisual(clusterGroupRef.current?._spiderfied)
    }

    map.on('click', handleMapCollapseVisual)
    map.on('zoomstart', handleMapCollapseVisual)

    return () => {
      map.off('click', handleMapCollapseVisual)
      map.off('zoomstart', handleMapCollapseVisual)
    }
  }, [beginSpiderCollapseVisual, map])

  const collapseSpiderfiedCluster = useCallback((afterCollapse: () => void) => {
    const clusterGroup = clusterGroupRef.current
    const spiderfied = clusterGroup?._spiderfied

    if (!clusterGroup || !spiderfied) {
      afterCollapse()
      return
    }

    beginSpiderCollapseVisual(spiderfied)

    if (collapseTimeoutRef.current !== null) {
      window.clearTimeout(collapseTimeoutRef.current)
    }

    collapseTimeoutRef.current = window.setTimeout(() => {
      if (clusterGroup._spiderfied === spiderfied) {
        clusterGroup.unspiderfy()
      }
      collapseTimeoutRef.current = null
      afterCollapse()
    }, SPIDER_LEG_FADE_MS)
  }, [beginSpiderCollapseVisual])

  const handleClusterClick = useCallback((event: MarkerClusterClickEvent) => {
    const cluster = event.layer
    if (!cluster) return
    const spiderfied = clusterGroupRef.current?._spiderfied
    if (spiderfied && spiderfied !== cluster) {
      beginSpiderCollapseVisual(spiderfied)
    }
    cluster.spiderfy()
  }, [beginSpiderCollapseVisual])

  const handleMarkerSelect = useCallback((photo: PhotoLocation, marker: PhotoMarker) => {
    const spiderfied = clusterGroupRef.current?._spiderfied
    const selection = {
      photo,
      clusterPhotos: spiderfied && spiderfied.getAllChildMarkers().includes(marker)
        ? photosFromMarkers(spiderfied.getAllChildMarkers())
        : [photo],
    }

    if (spiderfied && !spiderfied.getAllChildMarkers().includes(marker)) {
      collapseSpiderfiedCluster(() => onMarkerClick(selection))
      return
    }
    onMarkerClick(selection)
  }, [collapseSpiderfiedCluster, onMarkerClick])

  return (
    <MarkerClusterGroup
      ref={clusterGroupRef}
      chunkedLoading
      showCoverageOnHover={false}
      maxClusterRadius={80}
      animate={true}
      iconCreateFunction={createClusterIcon}
      zoomToBoundsOnClick={false}
      spiderfyOnMaxZoom={false}
      spiderfyDistanceMultiplier={2}
      spiderfyShapePositions={spiderfyShapePositions}
      spiderLegPolylineOptions={spiderLegPolylineOptions}
      removeOutsideVisibleBounds={true}
      onClick={handleClusterClick}
    >
      {photos.map((photo) => (
        <Marker
          key={photo.id}
          position={[photo.lat, photo.lng]}
          icon={photoIconFactory.get(photo)}
          eventHandlers={{ click: (event) => handleMarkerSelect(photo, event.target as PhotoMarker) }}
          ref={(marker) => { if (marker) (marker as PhotoMarker).__photo = photo }}
        />
      ))}
    </MarkerClusterGroup>
  )
})

/* ─── MapPage ────────────────────────────────────────────────────────────── */

export function MapPage() {
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const filterParam = searchParams.get('filter')
  const initialFilter: FilterId = isFilterId(filterParam) ? filterParam : 'all'
  const initialSelected = initialPhotoFromId(searchParams.get('selected'))
  const [selected, setSelected] = useState<PhotoLocation | null>(initialSelected)
  const [selectedClusterPhotoIds, setSelectedClusterPhotoIds] = useState<string[]>(
    initialSelected ? [initialSelected.id] : [],
  )
  const [activeFilter, setActiveFilter] = useState<FilterId>(initialFilter)
  const [isMapLayoutReady, setIsMapLayoutReady] = useState(false)
  const [viewport, setViewport] = useState<MapViewport>({
    lat: clampLatitude(parseCoordinate(searchParams.get('lat'), DEFAULT_CENTER[0])),
    lng: normalizeLongitude(parseCoordinate(searchParams.get('lng'), DEFAULT_CENTER[1])),
    zoom: parseZoom(searchParams.get('z'), DEFAULT_ZOOM),
  })
  const [imageLoaded, setImageLoaded] = useState(false)
  const [slideDirection, setSlideDirection] = useState<1 | -1>(1)
  const [dragX, setDragX] = useState(0)
  const isDraggingRef = useRef(false)
  const pointerStartRef = useRef<{ x: number; y: number; t: number } | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const sheetDragControls = useDragControls()
  const backState = useMemo(() => ({
    backTo: `${location.pathname}${location.search}`,
    backLabel: mapPaper.backToMap,
  }), [location.pathname, location.search])
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches,
  )

  useEffect(() => {
    const mql = window.matchMedia('(min-width: 1024px)')
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  const handleMarkerClick = useCallback(({ photo, clusterPhotos }: PhotoSelectionContext) => {
    setImageLoaded(false)
    setSelectedClusterPhotoIds(clusterPhotos.map((clusterPhoto) => clusterPhoto.id))
    setSelected(photo)
  }, [])

  const handleClose = useCallback(() => {
    setImageLoaded(false)
    setSelectedClusterPhotoIds([])
    setSelected(null)
  }, [])

  const handleDragEnd = useCallback(
    (_: unknown, info: PanInfo) => {
      if (info.offset.y > 100 || info.velocity.y > 500) {
        handleClose()
      }
    },
    [handleClose],
  )

  const navigatePhoto = useCallback((direction: 'prev' | 'next', photos: PhotoLocation[], current: PhotoLocation | null) => {
    if (!current || photos.length === 0) return
    const idx = photos.findIndex((p) => p.id === current.id)
    if (idx === -1) return
    const nextIdx = direction === 'next'
      ? (idx + 1) % photos.length
      : (idx - 1 + photos.length) % photos.length
    setSlideDirection(direction === 'next' ? 1 : -1)
    setDragX(0)
    setImageLoaded(false)
    setSelected(photos[nextIdx])
  }, [])

  const filteredPhotos = useMemo(() => photoLocations.filter((photo) => {
    if (activeFilter === 'all') return true
    if (activeFilter === 'linked') return Boolean(photo.relatedPosts && photo.relatedPosts.length > 0)
    return true
  }), [activeFilter])
  const visibleSelected = selected && filteredPhotos.some((photo) => photo.id === selected.id)
    ? selected
    : null
  const visiblePhotoMap = useMemo(
    () => new Map(filteredPhotos.map((photo) => [photo.id, photo])),
    [filteredPhotos],
  )
  const activeClusterPhotos = useMemo(() => {
    if (!visibleSelected) return []

    const clusterPhotos = selectedClusterPhotoIds
      .map((photoId) => visiblePhotoMap.get(photoId) ?? null)
      .filter((photo): photo is PhotoLocation => photo !== null)

    if (clusterPhotos.some((photo) => photo.id === visibleSelected.id)) {
      return clusterPhotos
    }

    return [visibleSelected]
  }, [selectedClusterPhotoIds, visiblePhotoMap, visibleSelected])
  const canNavigateCluster = activeClusterPhotos.length > 1
  // Identity of the cluster itself (not the current photo) — used to fade the
  // counter only when you jump to a *different* group, not on within-cluster paging.
  const clusterKey = activeClusterPhotos.map((photo) => photo.id).join(',')
  const activeClusterIndex = visibleSelected
    ? activeClusterPhotos.findIndex((photo) => photo.id === visibleSelected.id)
    : -1
  const photoViewerHeight = isDesktop ? 'min(58vh, 560px)' : 'min(46vh, 420px)'
  const photoViewerMinHeight = isDesktop ? '320px' : '240px'

  useEffect(() => {
    const nextParams = new URLSearchParams()
    nextParams.set('lat', viewport.lat.toFixed(5))
    nextParams.set('lng', viewport.lng.toFixed(5))
    nextParams.set('z', String(viewport.zoom))

    if (activeFilter !== 'all') {
      nextParams.set('filter', activeFilter)
    }

    if (visibleSelected) {
      nextParams.set('selected', visibleSelected.id)
    }

    if (nextParams.toString() === searchParams.toString()) return
    setSearchParams(nextParams, { replace: true })
  }, [activeFilter, searchParams, setSearchParams, viewport, visibleSelected])

  useEffect(() => {
    if (!selected) return

    // On desktop the card is a non-modal inspector sitting beside a live map:
    // don't steal focus on open (the user's focus stays on the map), and don't
    // trap Tab inside the panel. On mobile it's a true modal bottom sheet, so
    // we capture focus, restore it on close, and cycle Tab within the sheet.
    if (!isDesktop) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null

      closeButtonRef.current?.focus()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        handleClose()
        return
      }

      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        navigatePhoto('prev', activeClusterPhotos, selected)
        return
      }

      if (event.key === 'ArrowRight') {
        event.preventDefault()
        navigatePhoto('next', activeClusterPhotos, selected)
        return
      }

      if (event.key !== 'Tab' || isDesktop) return

      const panel = panelRef.current
      if (!panel) return

      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hasAttribute('disabled') && !element.getAttribute('aria-hidden'))

      if (focusable.length === 0) {
        event.preventDefault()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement

      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      if (!isDesktop) previousFocusRef.current?.focus()
    }
  }, [activeClusterPhotos, handleClose, isDesktop, navigatePhoto, selected])


  return (
    <div
      className="fixed inset-0 z-40"
      style={{ background: 'var(--color-paper)' }}
    >
      {/* ── Header overlay ──────────────────────────────────────────────── */}
      <header
        className="absolute top-0 left-0 right-0 z-[1000] flex flex-col px-4 py-2 sm:px-6 sm:py-3"
        style={{
          background:      'color-mix(in srgb, var(--color-paper) 88%, transparent)',
          backdropFilter:  'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
        }}
      >
        {/* Top row: section nav + theme toggle */}
        <div className="flex items-center justify-between gap-4 w-full -ml-1.5">
          <SiteNav />
          <EditionToggle />
        </div>

        {/* Section banner — shared masthead template, filters set at its right */}
        <div className="mt-1 sm:mt-2">
          <SectionBanner
            folio={mapPaper.folio}
            label={mapPaper.label}
            note={`${filteredPhotos.length} ${mapPaper.counterNoun}`}
            bottomRule="single"
            labelAs="h1"
            aside={FILTER_OPTIONS.map((filter) => {
              const active = activeFilter === filter.id
              return (
                <button
                  key={filter.id}
                  aria-pressed={active}
                  onClick={() => {
                    const nextFilter = filter.id
                    setActiveFilter(nextFilter)
                    if (selected) {
                      const willRemainVisible = photoLocations.some((photo) => {
                        if (photo.id !== selected.id) return false
                        if (nextFilter === 'all') return true
                        return Boolean(photo.relatedPosts && photo.relatedPosts.length > 0)
                      })

                      if (!willRemainVisible) {
                        handleClose()
                      }
                    }
                  }}
                  className="inline-flex items-center min-h-11 -my-3.5 font-mono text-[11px] tracking-[0.22em] uppercase transition-colors duration-200 cursor-pointer bg-transparent border-none"
                  style={{ color: active ? 'var(--color-crimson)' : 'var(--color-subtle)' }}
                >
                  <span
                    className="pb-0.5"
                    style={{ borderBottom: active ? '1.5px solid var(--color-crimson)' : '1.5px solid transparent' }}
                  >
                    {filter.label}
                  </span>
                </button>
              )
            })}
          />
        </div>
      </header>

      <main id="main-content" className="h-full">
        {/* ── Map ─────────────────────────────────────────────────────────── */}
        <MapContainer
          center={[viewport.lat, viewport.lng]}
          zoom={viewport.zoom}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          maxBounds={WORLD_BOUNDS}
          maxBoundsViscosity={1}
          zoomControl={false}
          scrollWheelZoom={true}
          style={{ width: '100%', height: '100%' }}
          className="map-container"
        >
          <ThemeAwareTiles />
          <EnsureFreshMapLayout onReady={() => setIsMapLayoutReady(true)} />
          <ZoomControls />
          <ResponsiveMinZoom />
          <MapKeyboardControl paused={Boolean(visibleSelected)} />
          <MapViewportSync onViewportChange={setViewport} />
          {isMapLayoutReady && (
            <PhotoMarkerClusters
              photos={filteredPhotos}
              onMarkerClick={handleMarkerClick}
            />
          )}
        </MapContainer>

        {/* ── Loading overlay ──────────────────────────────────────────────── */}
        <AnimatePresence>
          {!isMapLayoutReady && (
            <motion.div
              key="map-loader"
              initial={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
              className="absolute inset-0 z-[999] flex items-center justify-center pointer-events-none"
              style={{ background: 'var(--color-paper)' }}
            >
              <div className="flex flex-col items-center gap-3">
                <div className="h-px w-10 bg-[var(--color-crimson)] animate-pulse" />
                <span
                  className="font-mono text-[10px] tracking-[0.22em] uppercase"
                  style={{ color: 'var(--color-subtle)' }}
                >
                  {mapPaper.loading}
                </span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── Bottom sheet ────────────────────────────────────────────────── */}
        <AnimatePresence>
          {visibleSelected && (
            <>
              {/* Scrim — tap to close */}
              <motion.div
                key="scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 z-[1001] bg-black/25 lg:bg-transparent lg:pointer-events-none"
                onClick={handleClose}
                aria-hidden="true"
              />

              {/* Sheet */}
              <motion.div
                key="sheet"
                initial={{ y: '100%' }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: '100%', opacity: 0 }}
                transition={{ type: 'spring', damping: 28, stiffness: 260, mass: 0.8 }}
                drag={isDesktop ? false : 'y'}
                dragControls={sheetDragControls}
                dragListener={false}
                dragConstraints={{ top: 0 }}
                dragElastic={0.2}
                onDragEnd={handleDragEnd}
                className="absolute bottom-0 left-0 right-0 z-[1002] max-h-[85vh] flex flex-col rounded-t-2xl overflow-hidden shadow-2xl lg:top-24 lg:right-6 lg:left-auto lg:w-[min(440px,38vw)] lg:max-h-[calc(100vh-7rem)] lg:rounded-2xl"
                style={{
                  background: 'var(--color-surface)',
                  borderTop: '1px solid var(--color-rule)',
                  borderLeft: '1px solid var(--color-rule)',
                  borderRight: '1px solid var(--color-rule)',
                  borderBottom: '1px solid var(--color-rule)',
                }}
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal={!isDesktop}
                aria-labelledby={`map-photo-title-${visibleSelected.id}`}
                ref={panelRef}
              >
                <div
                  className="relative flex items-center justify-center px-4 pt-3 pb-2 flex-shrink-0 border-b border-[var(--color-rule)] cursor-grab active:cursor-grabbing"
                  style={{ touchAction: 'none' }}
                  onPointerDown={(e) => { if (!isDesktop) sheetDragControls.start(e) }}
                >
                  <div className="w-9 h-1 rounded-full lg:hidden" style={{ background: 'var(--color-rule)' }} />

                  {/* Photo navigation */}
                  {isDesktop && canNavigateCluster && (
                    <div className="absolute left-3 top-3 flex items-center gap-1 z-10">
                      <button
                        onClick={() => navigatePhoto('prev', activeClusterPhotos, visibleSelected)}
                        className="w-8 h-8 flex items-center justify-center rounded-full cursor-pointer border-none transition-colors duration-200"
                        style={{ background: 'var(--color-paper)', color: 'var(--color-muted)' }}
                        aria-label="Previous photo"
                        aria-keyshortcuts="ArrowLeft"
                      >
                        <FiChevronLeft size={15} />
                      </button>
                      <button
                        onClick={() => navigatePhoto('next', activeClusterPhotos, visibleSelected)}
                        className="w-8 h-8 flex items-center justify-center rounded-full cursor-pointer border-none transition-colors duration-200"
                        style={{ background: 'var(--color-paper)', color: 'var(--color-muted)' }}
                        aria-label="Next photo"
                        aria-keyshortcuts="ArrowRight"
                      >
                        <FiChevronRight size={15} />
                      </button>
                    </div>
                  )}

                  {isDesktop && canNavigateCluster && activeClusterIndex !== -1 && (
                    <motion.div
                      key={clusterKey}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.12 }}
                      className="font-mono text-[10px] tracking-[0.14em] uppercase"
                      style={{ color: 'var(--color-subtle)' }}
                    >
                      {activeClusterIndex + 1} / {activeClusterPhotos.length}
                    </motion.div>
                  )}

                  <button
                    ref={closeButtonRef}
                    onClick={handleClose}
                    className="absolute right-2 top-2 w-11 h-11 md:right-3 md:top-3 md:w-8 md:h-8 flex items-center justify-center rounded-full cursor-pointer border-none transition-colors duration-200 z-10"
                    style={{ background: 'var(--color-paper)', color: 'var(--color-muted)' }}
                    aria-label="Close"
                    aria-keyshortcuts="Escape"
                  >
                    <FiX size={15} />
                  </button>
                </div>

                {/* Scrollable content — <figure> so img + figcaption are semantically paired (SEO) */}
                <figure className="overflow-y-auto overscroll-contain m-0">
                  {/* Photo with swipe */}
                  <div
                    className="relative w-full overflow-hidden"
                    style={{
                      height: photoViewerHeight,
                      minHeight: photoViewerMinHeight,
                      background: 'var(--color-rule)',
                      touchAction: canNavigateCluster && !isDesktop ? 'pan-y pinch-zoom' : 'auto',
                    }}
                    onPointerDown={canNavigateCluster && !isDesktop ? (e: ReactPointerEvent) => {
                      pointerStartRef.current = { x: e.clientX, y: e.clientY, t: Date.now() }
                      isDraggingRef.current = false
                      setDragX(0)
                    } : undefined}
                    onPointerMove={canNavigateCluster && !isDesktop ? (e: ReactPointerEvent) => {
                      const start = pointerStartRef.current
                      if (!start) return
                      const dx = e.clientX - start.x
                      const dy = e.clientY - start.y
                      if (!isDraggingRef.current) {
                        if (Math.abs(dx) > 5 && Math.abs(dx) > Math.abs(dy) * 0.8) {
                          isDraggingRef.current = true
                          ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
                        } else {
                          return
                        }
                      }
                      e.preventDefault()
                      setDragX(dx)
                    } : undefined}
                    onPointerUp={canNavigateCluster && !isDesktop ? (e: ReactPointerEvent) => {
                      const start = pointerStartRef.current
                      pointerStartRef.current = null
                      if (!isDraggingRef.current || !start) {
                        setDragX(0)
                        return
                      }
                      isDraggingRef.current = false
                      ;(e.target as HTMLElement).releasePointerCapture?.(e.pointerId)
                      const dx = e.clientX - start.x
                      const dt = Math.max(Date.now() - start.t, 1)
                      const velocity = (dx / dt) * 1000
                      if (dx <= -PHOTO_SWIPE_THRESHOLD || velocity <= -PHOTO_SWIPE_VELOCITY) {
                        navigatePhoto('next', activeClusterPhotos, visibleSelected)
                      } else if (dx >= PHOTO_SWIPE_THRESHOLD || velocity >= PHOTO_SWIPE_VELOCITY) {
                        navigatePhoto('prev', activeClusterPhotos, visibleSelected)
                      } else {
                        setDragX(0)
                      }
                    } : undefined}
                    onPointerCancel={canNavigateCluster && !isDesktop ? () => {
                      pointerStartRef.current = null
                      isDraggingRef.current = false
                      setDragX(0)
                    } : undefined}
                  >
                    <div
                      className="absolute inset-0"
                      style={{
                        transform: dragX !== 0 ? `translateX(${dragX}px)` : undefined,
                        willChange: dragX !== 0 ? 'transform' : undefined,
                      }}
                    >
                    <AnimatePresence initial={false} mode="popLayout" custom={slideDirection}>
                      <motion.div
                        key={visibleSelected.id}
                        custom={slideDirection}
                        variants={{
                          enter: (dir: number) => ({ x: `${dir * 100}%`, opacity: 0.5 }),
                          center: { x: 0, opacity: 1 },
                          exit: (dir: number) => ({ x: `${dir * -100}%`, opacity: 0.5 }),
                        }}
                        initial="enter"
                        animate="center"
                        exit="exit"
                        transition={{ type: 'spring', damping: 30, stiffness: 300, mass: 0.8 }}
                        className="absolute inset-0 flex items-center justify-center p-3 sm:p-4"
                      >
                        <img
                          src={visibleSelected.thumbnail}
                          alt=""
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-110 blur-xl transition-opacity duration-300"
                          style={{ opacity: imageLoaded ? 0.6 : 1 }}
                          draggable={false}
                        />
                        <div className="pointer-events-none absolute inset-0 bg-black/10" />
                        <div
                          className="relative z-[1] flex max-w-full max-h-full items-center justify-center transition-opacity duration-300"
                          style={{ opacity: imageLoaded ? 1 : 0 }}
                        >
                          <picture className="contents">
                            {avifSrcSetFor(visibleSelected.image) && (
                              <source
                                type="image/avif"
                                srcSet={avifSrcSetFor(visibleSelected.image)}
                                sizes="(max-width: 640px) 100vw, 720px"
                              />
                            )}
                            <img
                              src={visibleSelected.image}
                              srcSet={srcSetFor(visibleSelected.image)}
                              sizes="(max-width: 640px) 100vw, 720px"
                              width={dimensionsFor(visibleSelected.image)?.width}
                              height={dimensionsFor(visibleSelected.image)?.height}
                              alt={visibleSelected.alt}
                              className="block max-w-full max-h-full w-auto h-auto rounded-2xl shadow-[0_10px_28px_rgba(0,0,0,0.16)]"
                              onLoad={() => setImageLoaded(true)}
                              draggable={false}
                            />
                          </picture>
                        </div>
                      </motion.div>
                    </AnimatePresence>
                    </div>

                    {/* Prev/Next buttons — mobile only */}
                    {!isDesktop && canNavigateCluster && (
                      <>
                        <button
                          onClick={() => navigatePhoto('prev', activeClusterPhotos, visibleSelected)}
                          className="absolute left-2 top-1/2 -translate-y-1/2 z-[2] w-9 h-9 flex items-center justify-center rounded-full border-none cursor-pointer"
                          style={{ background: 'rgba(0,0,0,0.45)', color: '#fff', backdropFilter: 'blur(6px)' }}
                          aria-label="Previous photo"
                        >
                          <FiChevronLeft size={18} />
                        </button>
                        <button
                          onClick={() => navigatePhoto('next', activeClusterPhotos, visibleSelected)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 z-[2] w-9 h-9 flex items-center justify-center rounded-full border-none cursor-pointer"
                          style={{ background: 'rgba(0,0,0,0.45)', color: '#fff', backdropFilter: 'blur(6px)' }}
                          aria-label="Next photo"
                        >
                          <FiChevronRight size={18} />
                        </button>
                      </>
                    )}

                    {/* Pagination dots — mobile only */}
                    {!isDesktop && canNavigateCluster && (
                      <div className="absolute bottom-2 left-0 right-0 z-[2] flex items-center justify-center gap-1.5">
                        {activeClusterPhotos.length <= 8
                          ? activeClusterPhotos.map((photo, i) => (
                            <div
                              key={photo.id}
                              className="rounded-full transition-all duration-200"
                              style={{
                                width: i === activeClusterIndex ? 7 : 5,
                                height: i === activeClusterIndex ? 7 : 5,
                                background: i === activeClusterIndex
                                  ? 'rgba(255,255,255,0.95)'
                                  : 'rgba(255,255,255,0.45)',
                                boxShadow: '0 0 3px rgba(0,0,0,0.3)',
                              }}
                            />
                          ))
                          : (
                            <span
                              className="font-mono text-[10px] px-2 py-0.5 rounded-full"
                              style={{
                                background: 'rgba(0,0,0,0.45)',
                                color: 'rgba(255,255,255,0.9)',
                                backdropFilter: 'blur(4px)',
                              }}
                            >
                              {activeClusterIndex + 1} / {activeClusterPhotos.length}
                            </span>
                          )
                        }
                      </div>
                    )}
                  </div>

                  {/* Info — <figcaption> pairs this caption text with the image above for image SEO.
                      Keyed on the photo id so the metadata gently crossfades on swap rather than hard-cutting. */}
                  <motion.figcaption
                    key={visibleSelected.id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.12 }}
                    className="px-5 pt-4 pb-6"
                  >
                    {/* Category + location */}
                    <div className="flex items-center gap-3 mb-3 flex-wrap">
                      {visibleSelected.category && (
                        <>
                          <span className="font-mono text-[10px] tracking-[0.28em] uppercase text-[var(--color-crimson)]">
                            {visibleSelected.category}
                          </span>
                          <div className="h-px w-4 bg-[var(--color-rule)]" />
                        </>
                      )}
                      <span
                        className="flex items-center gap-1 font-mono text-[10px] tracking-[0.22em] uppercase"
                        style={{ color: 'var(--color-subtle)' }}
                      >
                        <FiMapPin size={10} />
                        {visibleSelected.location}
                      </span>
                    </div>

                    {/* Title */}
                    <h2
                      id={`map-photo-title-${visibleSelected.id}`}
                      className="font-display text-[20px] sm:text-[22px] font-semibold leading-snug mb-1"
                      style={{ color: 'var(--color-ink)' }}
                    >
                      {visibleSelected.title}
                    </h2>

                    {/* Subtitle */}
                    {visibleSelected.subtitle && (
                      <p
                        className="font-body text-[13px] mb-3"
                        style={{ color: 'var(--color-muted)' }}
                      >
                        {visibleSelected.subtitle}
                      </p>
                    )}

                    {(visibleSelected.date || visibleSelected.cameraModel) && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4">
                        {visibleSelected.date && (
                          <div
                            className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.22em] uppercase"
                            style={{ color: 'var(--color-subtle)' }}
                          >
                            <FiCalendar size={10} />
                            {formatDate(visibleSelected.date)}
                          </div>
                        )}
                        {visibleSelected.cameraModel && (
                          <div
                            className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.22em] uppercase"
                            style={{ color: 'var(--color-subtle)' }}
                          >
                            <FiCamera size={10} />
                            {visibleSelected.cameraModel}
                          </div>
                        )}
                      </div>
                    )}

                    {visibleSelected.description && (
                      <p
                        className="font-body text-[13px] leading-relaxed mb-4"
                        style={{ color: 'var(--color-muted)' }}
                      >
                        {visibleSelected.description}
                      </p>
                    )}

                    {/* Related posts */}
                    {visibleSelected.relatedPosts && visibleSelected.relatedPosts.length > 0 && (
                      <div className="flex flex-col gap-2 border-t border-[var(--color-rule)] pt-4">
                        <p
                          className="font-mono text-[10px] tracking-[0.28em] uppercase mb-1"
                          style={{ color: 'var(--color-subtle)' }}
                        >
                          {visibleSelected.relatedPosts.length === 1 ? mapPaper.related.one : mapPaper.related.many}
                        </p>
                        {visibleSelected.relatedPosts.map((post) => (
                          <Link
                            key={post.postId}
                            to={getPostPath(post.postId)}
                            state={backState}
                            className="group w-full flex items-center gap-3 py-2 font-display text-[14px] font-medium transition-colors duration-200 text-left"
                            style={{ color: 'var(--color-ink)' }}
                          >
                            <FiBookOpen size={13} className="flex-shrink-0 text-[var(--color-crimson)]" />
                            <span className="flex-1 group-hover:text-[var(--color-crimson)] transition-colors duration-200">{post.title}</span>
                            <FiArrowUpRight size={12} className="text-[var(--color-rule)] group-hover:text-[var(--color-crimson)] transition-colors duration-200" />
                          </Link>
                        ))}
                      </div>
                    )}

                    {/* Photo credit — carries the "Dulanga Jayawardena" name signal for image SEO */}
                    {visibleSelected.photoCredit && (
                      <p
                        className="font-mono text-[10px] tracking-[0.22em] uppercase mt-4"
                        style={{ color: 'var(--color-subtle)' }}
                      >
                        {mapPaper.photoCreditLabel}: {visibleSelected.photoCredit}
                      </p>
                    )}
                  </motion.figcaption>
                </figure>

                {/* Keyboard shortcut hints — desktop only */}
                <div
                  className="hidden lg:flex items-center justify-center gap-4 px-4 py-2 flex-shrink-0 border-t border-[var(--color-rule)]"
                >
                  {canNavigateCluster && (
                    <span
                      className="flex items-center gap-1.5 font-mono text-[10px]"
                      style={{ color: 'var(--color-subtle)' }}
                    >
                      <kbd
                        className="inline-flex items-center justify-center w-5 h-5 rounded text-[10px]"
                        style={{ background: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}
                      >
                        ←
                      </kbd>
                      <kbd
                        className="inline-flex items-center justify-center w-5 h-5 rounded text-[10px]"
                        style={{ background: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}
                      >
                        →
                      </kbd>
                      navigate
                    </span>
                  )}
                  <span
                    className="flex items-center gap-1.5 font-mono text-[10px]"
                    style={{ color: 'var(--color-subtle)' }}
                  >
                    <kbd
                      className="inline-flex items-center justify-center px-1.5 h-5 rounded text-[10px]"
                      style={{ background: 'var(--color-paper)', border: '1px solid var(--color-rule)' }}
                    >
                      esc
                    </kbd>
                    close
                  </span>
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </main>
    </div>
  )
}
