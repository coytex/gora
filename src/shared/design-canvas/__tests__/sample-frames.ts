/**
 * Three sample frames for the canvas, as a test fixture and for the dev seed script (qa/design-canvas/seed.ts). Not product code:
 * nothing reads this at run time. A small generic shop: a catalog and a cart on a phone, the catalog on the web.
 */
import { serializeFrame, type CanvasElement, type CanvasFrame } from "../format-v1"

/** The one picture the samples use, saved by the seed as canvas/media/<hash>.svg. */
export const SAMPLE_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffd9a8"/><stop offset="1" stop-color="#e58f4a"/></linearGradient></defs><rect width="120" height="120" fill="url(#g)"/><circle cx="60" cy="60" r="26" fill="#fff" fill-opacity=".55"/></svg>`

type E = Omit<CanvasElement, "x" | "y"> & { x?: number; y?: number }
const el = (e: E): CanvasElement => ({ x: 0, y: 0, ...e })

function card(prefix: string, y: number, title: string, price: string, src: string): CanvasElement[] {
  return [
    el({ id: prefix, t: "rect", x: 16, y, w: 358, h: 104, fill: "$surface", r: 12 }),
    el({ id: `${prefix}i`, t: "image", p: prefix, x: 12, y: 12, w: 80, h: 80, r: 8, src }),
    el({ id: `${prefix}t`, t: "text", p: prefix, x: 104, y: 14, w: 240, h: 24, text: title, size: 18, weight: 700 }),
    el({ id: `${prefix}p`, t: "text", p: prefix, x: 104, y: 44, w: 160, h: 20, text: price, size: 16, color: "$muted" }),
    el({ id: `${prefix}b`, t: "button", p: prefix, x: 104, y: 68, w: 110, h: 28, text: "В корзину", size: 14, r: 8, go: "screen:web/cart" }),
  ]
}

function tabbar(): CanvasElement[] {
  return [
    el({ id: "tabs", t: "rect", y: 772, w: 390, h: 72, fill: "$surface", stroke: "$border" }),
    el({ id: "t1", t: "icon", x: 40, y: 790, w: 28, h: 28, name: "home", color: "$accent" }),
    el({ id: "t2", t: "icon", x: 181, y: 790, w: 28, h: 28, name: "search", color: "$muted" }),
    el({ id: "t3", t: "icon", x: 322, y: 790, w: 28, h: 28, name: "user", color: "$muted" }),
  ]
}

export function sampleFrames(imageSrc = "media/sample.svg"): CanvasFrame[] {
  const catalog: CanvasFrame = {
    meta: { screen: "screen:web/catalog", dev: "m390", w: 390, h: 844, title: "Каталог", bg: "$bg", x: 0, y: 0 },
    elements: [
      el({ id: "top", t: "text", x: 24, y: 56, w: 342, h: 36, text: "Каталог", size: 28, weight: 700 }),
      el({ id: "q", t: "input", x: 16, y: 104, w: 358, h: 44, ph: "Поиск по каталогу", r: 12 }),
      el({ id: "qi", t: "icon", x: 336, y: 112, w: 28, h: 28, name: "search", color: "$muted" }),
      ...card("c1", 168, "Свежий багет", "120 ₽", imageSrc),
      ...card("c2", 288, "Круассан", "95 ₽", imageSrc),
      ...card("c3", 408, "Чиабатта", "140 ₽", imageSrc),
      el({ id: "note", t: "text", x: 24, y: 540, w: 342, h: 0, text: "Показаны 3 из 24 товаров. Остальные подгружаются при прокрутке списка.", size: 14, color: "$muted" }),
      ...tabbar(),
    ],
  }
  const cart: CanvasFrame = {
    meta: { screen: "screen:web/cart", dev: "m390", w: 390, h: 844, title: "Корзина", bg: "$bg", x: 470, y: 0 },
    elements: [
      el({ id: "back", t: "icon", x: 16, y: 56, w: 28, h: 28, name: "arrow-left", go: "screen:web/catalog" }),
      el({ id: "top", t: "text", x: 56, y: 54, w: 300, h: 32, text: "Корзина", size: 24, weight: 700 }),
      ...["Свежий багет", "Круассан"].flatMap((name, i) => [
        el({ id: `r${i}`, t: "rect", x: 16, y: 112 + i * 92, w: 358, h: 80, fill: "$surface", r: 12 }),
        el({ id: `r${i}i`, t: "image", p: `r${i}`, x: 10, y: 10, w: 60, h: 60, r: 8, src: imageSrc }),
        el({ id: `r${i}t`, t: "text", p: `r${i}`, x: 84, y: 14, w: 180, h: 22, text: name, size: 17, weight: 700 }),
        el({ id: `r${i}p`, t: "text", p: `r${i}`, x: 84, y: 42, w: 140, h: 20, text: i === 0 ? "1 × 120 ₽" : "2 × 95 ₽", size: 15, color: "$muted" }),
      ]),
      el({ id: "promo", t: "input", x: 16, y: 308, w: 358, h: 44, ph: "Промокод", r: 12 }),
      el({ id: "sum", t: "text", x: 24, y: 380, w: 200, h: 24, text: "Итого", size: 18 }),
      el({ id: "sumv", t: "text", x: 226, y: 380, w: 140, h: 24, text: "310 ₽", size: 18, weight: 700, align: "right" }),
      el({ id: "go", t: "button", x: 16, y: 704, w: 358, h: 52, text: "Оформить заказ", r: 12, go: "screen:web/checkout" }),
    ],
  }
  const web: CanvasFrame = {
    meta: { screen: "screen:web/catalog", dev: "web1200", w: 1200, h: 760, title: "Каталог, веб", bg: "$bg", x: 940, y: 0 },
    elements: [
      el({ id: "bar", t: "rect", w: 1200, h: 72, fill: "$surface", stroke: "$border" }),
      el({ id: "logo", t: "text", x: 48, y: 22, w: 200, h: 28, text: "Магазин", size: 22, weight: 700 }),
      el({ id: "l1", t: "text", x: 700, y: 26, w: 90, h: 20, text: "Каталог", size: 16, color: "$accent", weight: 700 }),
      el({ id: "l2", t: "text", x: 810, y: 26, w: 90, h: 20, text: "Доставка", size: 16, color: "$muted" }),
      el({ id: "l3", t: "button", x: 1000, y: 14, w: 152, h: 44, text: "Корзина", r: 10, go: "screen:web/cart" }),
      el({ id: "h", t: "text", x: 48, y: 120, w: 700, h: 56, text: "Свежая выпечка каждый день", size: 44, weight: 700 }),
      el({ id: "hs", t: "text", x: 48, y: 190, w: 560, h: 0, text: "Выберите товары и оформите заказ за минуту: доставка или самовывоз.", size: 18, color: "$muted" }),
      ...[0, 1, 2].flatMap((i) => {
        const x = 48 + i * 384
        return [
          el({ id: `g${i}`, t: "rect", x, y: 300, w: 360, h: 380, fill: "$surface", r: 16 }),
          el({ id: `g${i}i`, t: "image", p: `g${i}`, x: 16, y: 16, w: 328, h: 220, r: 12, src: imageSrc }),
          el({ id: `g${i}t`, t: "text", p: `g${i}`, x: 20, y: 254, w: 320, h: 26, text: ["Свежий багет", "Круассан", "Чиабатта"][i]!, size: 20, weight: 700 }),
          el({ id: `g${i}p`, t: "text", p: `g${i}`, x: 20, y: 286, w: 160, h: 22, text: ["120 ₽", "95 ₽", "140 ₽"][i]!, size: 17, color: "$muted" }),
          el({ id: `g${i}b`, t: "button", p: `g${i}`, x: 20, y: 322, w: 320, h: 44, text: "В корзину", r: 10 }),
        ]
      }),
    ],
  }
  return [catalog, cart, web]
}

/** The same three as the text of their files, in canonical form. */
export function sampleFrameTexts(imageSrc?: string): Array<{ path: string; text: string }> {
  return sampleFrames(imageSrc).map((f) => {
    const [, app, slug] = /^screen:([^/]+)\/(.+)$/.exec(f.meta.screen)!
    return { path: `canvas/${app}/${slug}.${f.meta.dev}.jsonl`, text: serializeFrame(f) }
  })
}
