import mongoose from 'mongoose'

const MessageSchema = new mongoose.Schema(
  {
    sender: { type: String, enum: ['user', 'bot'], required: true },
    text: { type: String, required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
)

const ChatSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    messages: { type: [MessageSchema], default: [] },
  },
  { timestamps: true }
)

export default mongoose.model('Chat', ChatSchema)
