import { z } from 'zod'

export const IdSchema = z.string().uuid()

export const LoginRequestSchema = z.object({
  login: z.string().min(1),
  password: z.string(),
})

export const RefreshRequestSchema = z.object({
  refreshToken: z.string(),
})

export const OrderListQuerySchema = z.object({
  status: z.enum(['new', 'confirmed', 'completed', 'cancelled']).optional(),
  limit: z.coerce.number().optional(),
})

export const OrderSubmitRequestSchema = z.object({
  id: IdSchema,
  customerId: IdSchema,
  items: z.array(z.object({ productId: IdSchema, quantity: z.number().int() })),
  note: z.string().nullable().optional(),
})

export const OrderStatusChangeRequestSchema = z.object({
  status: z.enum(['new', 'confirmed', 'completed', 'cancelled']),
})

export const ProductInputSchema = z.object({
  sku: z.string(),
  name: z.string(),
  price: z.number(),
})

export const ProductPatchSchema = ProductInputSchema.partial()

export const ThemeSchema = z
  .object({ mode: z.enum(['light', 'dark']) })
  .extend({ accent: z.string().optional() })

export const PickedSchema = ProductInputSchema.pick({ sku: true })
