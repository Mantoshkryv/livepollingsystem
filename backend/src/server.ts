import express, { Request, Response } from 'express';
import http from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();

const app = express();
const server = http.createServer(app);

const io = new SocketIOServer(server, {
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    methods: ['GET', 'POST'],
  },
});

// Middleware
app.use(cors());
app.use(express.json());

// MongoDB Connection
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/polling-system';
mongoose.connect(MONGODB_URI)
  .then(() => console.log('[DB] Connected to MongoDB'))
  .catch(err => console.error('[DB] Connection failed:', err));

// Import Models
import { Poll } from './models/Poll';
import { Vote } from './models/Vote';

// Import Service
import { PollService } from './services/PollService';

const pollService = new PollService();

// Store active polls in memory for quick access
const activePollsMap = new Map<string, any>();

// Socket.io Connection Handler
io.on('connection', (socket: Socket) => {
  console.log(`[SOCKET] User connected: ${socket.id}`);

  // ===== TEACHER EVENTS =====

  socket.on('poll:create', async (data: any) => {
    try {
      console.log('[EVENT] poll:create', data);
      const poll = await pollService.createPoll(
        data.question,
        data.options,
        data.duration,
        data.teacherId
      );

      activePollsMap.set(poll._id.toString(), poll);

      socket.emit('poll:created', {
        pollId: poll._id.toString(),
        question: poll.question,
        options: poll.options,
        duration: poll.duration,
        status: 'draft'
      });

      console.log(`[POLL] Created: ${poll._id}`);
    } catch (error: any) {
      socket.emit('error', { message: 'Failed to create poll' });
      console.error('[ERROR] poll:create failed:', error);
    }
  });

  socket.on('poll:start', async (data: any) => {
    try {
      console.log('[EVENT] poll:start', data);
      const poll = await pollService.startPoll(data.pollId);
      
      activePollsMap.set(poll._id.toString(), poll);

      const startTime = new Date(poll.startedAt!);
      io.emit('poll:started', {
        poll: {
          _id: poll._id.toString(),
          question: poll.question,
          options: poll.options,
          duration: poll.duration,
          status: 'active'
        },
        startTime: startTime.getTime()
      });

      console.log(`[POLL] Started: ${poll._id}`);

      // Auto-complete poll after duration
      setTimeout(async () => {
        try {
          await pollService.completePoll(poll._id.toString());
          io.emit('poll:completed', { pollId: poll._id.toString() });
          console.log(`[POLL] Auto-completed: ${poll._id}`);
        } catch (err) {
          console.error('[ERROR] Auto-complete failed:', err);
        }
      }, poll.duration * 1000);

    } catch (error: any) {
      socket.emit('error', { message: 'Failed to start poll' });
      console.error('[ERROR] poll:start failed:', error);
    }
  });

  // ===== STUDENT EVENTS =====

  socket.on('poll:answer', async (data: any) => {
    try {
      console.log('[EVENT] poll:answer', data);
      
      // Generate unique session ID for this vote
      const sessionId = socket.id + '-' + data.studentName;

      const vote = await pollService.submitVote(
        data.pollId,
        data.questionId,
        data.studentName,
        sessionId,
        data.selectedOption
      );

      if (!vote) {
        socket.emit('error', { message: 'You have already voted for this question' });
        console.log(`[VOTE] Duplicate attempt: ${sessionId}`);
        return;
      }

      // Get updated results
      const results = await pollService.getPollResults(data.pollId, data.questionId);
      const totalVotes = await pollService.getStudentCount(data.pollId, data.questionId);

      // Broadcast to all
      io.emit('poll:results-updated', {
        results,
        totalVotes,
        questionId: data.questionId
      });

      socket.emit('poll:answer-received', { success: true });
      console.log(`[VOTE] Recorded: ${data.studentName} on ${data.selectedOption}`);

    } catch (error: any) {
      socket.emit('error', { message: 'Failed to submit vote' });
      console.error('[ERROR] poll:answer failed:', error);
    }
  });

  socket.on('poll:get-results', async (data: any) => {
    try {
      console.log('[EVENT] poll:get-results', data);
      const results = await pollService.getPollResults(data.pollId, data.questionId);
      const totalVotes = await pollService.getStudentCount(data.pollId, data.questionId);

      socket.emit('poll:results', {
        results,
        totalVotes
      });
    } catch (error: any) {
      socket.emit('error', { message: 'Failed to fetch results' });
      console.error('[ERROR] poll:get-results failed:', error);
    }
  });

  socket.on('disconnect', () => {
    console.log(`[SOCKET] User disconnected: ${socket.id}`);
  });
});

// Health Check Route
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

// Start Server
const PORT = process.env.PORT || 5000;
server.listen(Number(PORT), () => {
  console.log(`\n[SERVER] 🚀 Backend running on http://localhost:${PORT}`);
  console.log(`[SERVER] CORS enabled for: ${process.env.FRONTEND_URL || 'http://localhost:3000'}\n`);
});

export { app, server, io };
