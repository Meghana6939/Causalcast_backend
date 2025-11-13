import { Router } from 'express'
import axios from 'axios'
import jwt from 'jsonwebtoken'
import Chat from '../models/Chat.js'

const router = Router()

function auth(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return res.status(401).json({ message: 'Missing token' })
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET || 'devsecret')
    req.userId = payload.sub
    next()
  } catch {
    return res.status(401).json({ message: 'Invalid token' })
  }
}

function isStockQuery(text) {
  return /(stock|price|quote|ticker|symbol|volatility|news|info)/i.test(text)
}

function extractSymbol(text) {
  const m = text.toUpperCase().match(/\b[A-Z]{1,5}\b/)
  return m ? m[0] : null
}

// Lightweight glossary of common stock market terms
const GLOSSARY = {
  'stock market': 'A marketplace where shares of publicly held companies are issued, bought, and sold (e.g., NYSE, NASDAQ).',
  stock: 'A security that represents ownership in a company and a claim on part of its assets and earnings.',
  share: 'A unit of ownership in a company. Owning shares gives you proportional claim on assets/earnings.',
  equity: 'Ownership interest in a company. Public equities are traded as shares (stocks).',
  index: 'A basket of securities that represents a segment of the market (e.g., S&P 500, NASDAQ 100).',
  etf: 'Exchange-Traded Fund. A fund that holds a basket of assets and trades like a stock.',
  mutualfund: 'An investment vehicle pooling money to buy a portfolio, priced once daily (NAV).',
  dividend: 'A distribution of a portion of a company’s earnings to shareholders, usually in cash.',
  pe: 'Price-to-Earnings ratio: stock price divided by earnings per share; a valuation multiple.',
  'p/e': 'Price-to-Earnings ratio: stock price divided by earnings per share; a valuation multiple.',
  eps: 'Earnings Per Share: a company’s profit divided by the number of outstanding shares.',
  beta: 'A measure of a stock’s volatility relative to the market (market beta = 1).',
  volatility: 'How much a price fluctuates over time, often measured by standard deviation or realized volatility.',
  marketcap: 'Market Capitalization: share price × shares outstanding; a company’s equity value.',
  'market cap': 'Market Capitalization: share price × shares outstanding; a company’s equity value.',
  liquidity: 'How easily an asset can be bought or sold without moving the price much.',
  spread: 'The difference between the bid price and the ask price. Lower spreads generally mean better liquidity.',
  bid: 'Highest price a buyer is willing to pay for a security at a given moment.',
  ask: 'Lowest price a seller is willing to accept for a security at a given moment.',
  limitorder: 'An order to buy/sell at a specific price or better.',
  marketorder: 'An order to buy/sell immediately at the best available price.',
  stoploss: 'An order that triggers a market order to sell once price hits a specified level, to limit losses.',
  shortselling: 'Selling borrowed shares to buy back later at a lower price; profits if the price falls.',
  diversification: 'Spreading investments across assets to reduce unsystematic risk.',
  riskpremium: 'The extra return investors demand for taking on additional risk over a risk-free asset.',
}

function lookupDefinition(text) {
  const q = String(text).toLowerCase()
  // Normalize spaces and symbols
  const norm = q.replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()
  // Common patterns like "what is X", "define X"
  const patterns = [/^what is (.+)\??$/, /^what's (.+)\??$/, /^define (.+)$/]
  for (const p of patterns) {
    const m = norm.match(p)
    if (m && m[1]) {
      const key = m[1].replace(/\s/g, '')
      if (GLOSSARY[key]) return GLOSSARY[key]
    }
  }
  // Direct term lookup
  const directKey = norm.replace(/\s/g, '')
  if (GLOSSARY[directKey]) return GLOSSARY[directKey]
  // Fuzzy contains check
  for (const k of Object.keys(GLOSSARY)) {
    if (directKey.includes(k)) return GLOSSARY[k]
  }
  return null
}

async function ensureChat(userId) {
  let chat = await Chat.findOne({ userId })
  if (!chat) chat = await Chat.create({ userId, messages: [] })
  return chat
}

router.get('/history', auth, async (req, res) => {
  const chat = await ensureChat(req.userId)
  res.json(chat.messages)
})

router.post('/message', auth, async (req, res) => {
  const { text } = req.body
  if (!text || typeof text !== 'string') return res.status(400).json({ message: 'text required' })

  const chat = await ensureChat(req.userId)

  // Save user message
  chat.messages.push({ sender: 'user', text })

  let reply = 'Sorry, I could not find an answer.'

  try {
    // 1) Try built-in glossary for general terminology
    const def = lookupDefinition(text)
    if (def) {
      reply = def
    } else if (isStockQuery(text)) {
      const symbol = extractSymbol(text) || 'AAPL'
      const fastapiUrl = process.env.MODELS_URL || 'http://localhost:8002/v1/predict'
      const baseUrl = fastapiUrl.replace('/v1/predict', '')

      if (/volatility/i.test(text)) {
        const { data } = await axios.get(`${baseUrl}/v1/volatility/${encodeURIComponent(symbol)}`)
        const latest = data?.volatility_stats?.latest
        reply = latest != null
          ? `Estimated recent volatility for ${symbol} is ${(latest * 100).toFixed(2)}%.` 
          : `Fetched volatility data for ${symbol}.`
      } else if (/info|about|details|company|sector|market cap/i.test(text)) {
        const { data } = await axios.get(`${baseUrl}/v1/stock-info/${encodeURIComponent(symbol)}`)
        const name = data?.company_name || symbol
        const price = data?.current_price
        const sector = data?.sector
        reply = `${name}${sector ? ` (${sector})` : ''}${price ? ` — current price $${price.toFixed(2)}` : ''}.`
      } else if (/price|quote|open|high|low|close/i.test(text)) {
        const { data } = await axios.get(`${baseUrl}/v1/stock-info/${encodeURIComponent(symbol)}`)
        const price = data?.current_price
        reply = price != null ? `Latest price for ${symbol} is $${price.toFixed(2)}.` : `Fetched info for ${symbol}.`
      } else {
        // Default to basic info if it's a stock-oriented query
        const { data } = await axios.get(`${baseUrl}/v1/stock-info/${encodeURIComponent(symbol)}`)
        const name = data?.company_name || symbol
        reply = `Here is some basic info about ${name}. Ask for 'volatility' or 'price' for specifics.`
      }
    } else {
      // General finance Q&A via Wikipedia summary (no API key)
      const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(text.trim())}`
      const { data } = await axios.get(url)
      reply = data?.extract ? data.extract : reply
    }
  } catch (e) {
    reply = 'Sorry, something went wrong while fetching data.'
  }

  chat.messages.push({ sender: 'bot', text: reply })
  await chat.save()

  res.json({ reply })
})

export default router
