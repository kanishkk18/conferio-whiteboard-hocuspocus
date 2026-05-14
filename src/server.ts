import 'dotenv/config'
import { Server, onAuthenticatePayload } from '@hocuspocus/server'
import { Database } from '@hocuspocus/extension-database'
import { Redis } from '@hocuspocus/extension-redis'
import { PrismaClient } from '@prisma/client'
import * as jwt from 'jsonwebtoken'
import * as Y from 'yjs'

// ─── Setup ────────────────────────────────────────────────────────────────────

const prisma = new PrismaClient()
const PORT = parseInt(process.env.PORT ?? '1234', 10)
const NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET!

if (!NEXTAUTH_SECRET) {
  console.error('[Hocuspocus] NEXTAUTH_SECRET is not set. Exiting.')
  process.exit(1)
}

// ─── Extensions ───────────────────────────────────────────────────────────────

const extensions = [
  new Database({
    /**
     * Called when a client opens a document.
     * Load existing Yjs binary from Neon — returns null if brand new board.
     */
    async fetch({ documentName }) {
      console.log(`[DB] Loading document: ${documentName}`)
      try {
        const snapshot = await prisma.whiteboardSnapshot.findUnique({
          where: { boardId: documentName },
        })
        if (!snapshot) {
          console.log(`[DB] No existing snapshot for ${documentName} — starting fresh`)
          return null
        }
        console.log(`[DB] Loaded ${snapshot.data.length} bytes for ${documentName}`)
        return snapshot.data
      } catch (e) {
        console.error(`[DB] Failed to load ${documentName}:`, e)
        return null
      }
    },

    /**
     * Called after changes settle (debounced by Hocuspocus).
     * Saves compacted Yjs state to Neon.
     */
    async store({ documentName, state, document }) {
      console.log(`[DB] Saving document: ${documentName}`)
      try {
        // Encode compacted state — avoids unbounded history growth
        const compacted = Buffer.from(Y.encodeStateAsUpdate(document))

        await prisma.whiteboardSnapshot.upsert({
          where: { boardId: documentName },
          create: {
            boardId: documentName,
            teamId: '', // filled in onAuthenticate via context — see below
            data: compacted,
          },
          update: {
            data: compacted,
          },
        })
        console.log(`[DB] Saved ${compacted.length} bytes for ${documentName}`)
      } catch (e) {
        console.error(`[DB] Failed to save ${documentName}:`, e)
      }
    },
  }),
]

// ── Redis extension — only enabled when REDIS_HOST is configured ──────────────
// Enables horizontal scaling: multiple Hocuspocus nodes stay in sync
if (process.env.REDIS_HOST) {
  console.log('[Hocuspocus] Redis enabled — horizontal scaling active')
  extensions.push(
    new Redis({
      host: process.env.REDIS_HOST,
      port: parseInt(process.env.REDIS_PORT ?? '6379', 10),
      password: process.env.REDIS_PASSWORD || undefined,
      options: {
        tls: process.env.REDIS_HOST.includes('upstash') ? {} : undefined,
      },
    }) as any
  )
} else {
  console.log('[Hocuspocus] Redis not configured — single node mode (fine for early scale)')
}

// ─── Server ───────────────────────────────────────────────────────────────────

const server = Server.configure({
  port: PORT,
  extensions,

  /**
   * Validate every incoming WebSocket connection.
   * token = short-lived JWT signed with NEXTAUTH_SECRET
   * documentName = boardId
   */
  async onAuthenticate({ token, documentName, connection }: onAuthenticatePayload) {
    if (!token) {
      throw new Error('No auth token provided')
    }

    let payload: { userId: string; teamId: string; boardId: string; exp: number }

    try {
      payload = jwt.verify(token, NEXTAUTH_SECRET) as any
    } catch (e) {
      console.warn(`[Auth] Invalid JWT for document ${documentName}`)
      throw new Error('Invalid or expired auth token')
    }

    // Ensure the token was issued for THIS board specifically
    if (payload.boardId !== documentName) {
      console.warn(`[Auth] Token boardId mismatch: ${payload.boardId} vs ${documentName}`)
      throw new Error('Token is not valid for this board')
    }

    // Verify the board actually exists and belongs to this team in Neon
    const board = await prisma.whiteboard.findUnique({
      where: { id: documentName },
    })

    if (!board) {
      throw new Error('Board not found')
    }

    if (board.teamId !== payload.teamId) {
      console.warn(`[Auth] Team mismatch for board ${documentName}`)
      throw new Error('Access denied')
    }

    console.log(`[Auth] ✓ userId=${payload.userId} boardId=${documentName}`)

    // Return context — available in other hooks as connection.context
    return {
      userId: payload.userId,
      teamId: payload.teamId,
    }
  },

  async onConnect({ documentName, context }) {
    console.log(`[Connect] userId=${context?.userId} joined board=${documentName}`)
  },

  async onDisconnect({ documentName, context }) {
    console.log(`[Disconnect] userId=${context?.userId} left board=${documentName}`)
  },

  async onDestroy() {
    await prisma.$disconnect()
    console.log('[Hocuspocus] Server shutting down')
  },
})

// ─── Start ────────────────────────────────────────────────────────────────────

server.listen().then(() => {
  console.log(`[Hocuspocus] ✓ Listening on port ${PORT}`)
  console.log(`[Hocuspocus] ws://localhost:${PORT}`)
})

// Graceful shutdown for PM2
process.on('SIGTERM', async () => {
  console.log('[Hocuspocus] SIGTERM received — shutting down gracefully')
  await server.destroy()
  process.exit(0)
})

process.on('SIGINT', async () => {
  await server.destroy()
  process.exit(0)
})
