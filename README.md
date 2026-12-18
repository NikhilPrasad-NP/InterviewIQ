# InterviewIQ

An AI voice-enabled mock interview web application built to help users practice interviews with dynamic question generation, real-time voice interaction, and post-interview evaluation.

**Live Demo:** https://interview-iq-roan-three.vercel.app

---

## Current Status

Core features are live and working end-to-end. Additional polish and secondary features are still in progress.

### What works right now
- User authentication (sign up / sign in) via **Clerk**
- Starting a mock interview session with dynamic AI-generated questions
- Voice-based interview interaction powered by the **Gemini API**
- Automated interview evaluation via **Supabase Edge Functions**
- Dashboard stats and practice history for **completed** interviews

> **Note:** Stats and practice time are only recorded and shown on the dashboard for interviews that are completed all the way through. Sessions exited halfway are excluded.

---

## Tech Stack

- **Frontend:** React, Vite, Tailwind CSS, Shadcn UI, React Router
- **Authentication:** Clerk
- **Backend & Database:** Supabase (Edge Functions: `generate-question`, `gemini-token`, `evaluate-interview`)
- **AI:** Gemini API (Voice & Evaluation)
- **Deployment:** Vercel (frontend), Supabase (edge functions)

---

## Project Structure

The frontend application lives inside the `client/` directory.

---
