/** Shapes shared by the business-chat channels (Telegram Business, WhatsApp Business). */
export type BizRole = "customer" | "agent" | "owner"
/** One stored message of a customer chat as the answering agent reads it (`messageId` is the channel's own id, numeric for Telegram). */
export interface BizMessage { id: number; messageId: number; role: BizRole; text: string; ts: number }
