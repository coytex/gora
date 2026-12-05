import { Worker } from 'bullmq'

new Worker('order-created', async (job) => {
  console.log('order created', job.id)
})
