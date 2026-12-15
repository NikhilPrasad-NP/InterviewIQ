import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    if (!GEMINI_API_KEY) {
      return Response.json(
        { error: "Missing GEMINI_API_KEY" },
        { status: 500, headers: corsHeaders }
      );
    }

    const { interviewId, jobRole, interviewType, difficulty, isEarlyExit, durationMinutes } = await req.json();

    if (!interviewId) {
      return Response.json(
        { error: "interviewId is required" },
        { status: 400, headers: corsHeaders }
      );
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // 1. Fetch interview metadata
    const { data: interview, error: interviewError } = await supabase
      .from("interviews")
      .select("id, role, interview_type, difficulty")
      .eq("id", interviewId)
      .single();

    if (interviewError || !interview) {
      return Response.json(
        { error: "Interview not found", details: interviewError },
        { status: 404, headers: corsHeaders }
      );
    }

    const resolvedRole = jobRole || interview.role || "Software Engineer";
    const resolvedType = interviewType || interview.interview_type || "general";
    const resolvedDifficulty = difficulty || interview.difficulty || "intermediate";

    // 2. Fetch questions
    const { data: questions, error: questionsError } = await supabase
      .from("questions")
      .select("id, question_number, question")
      .eq("interview_id", interviewId)
      .order("question_number", { ascending: true });

    if (questionsError) {
      return Response.json(
        { error: "Failed to load questions", details: questionsError },
        { status: 500, headers: corsHeaders }
      );
    }

    const questionList = questions || [];
    const questionIds = questionList.map((q) => q.id);

    // 3. Fetch answers
    let answerList: { id: string; question_id: string; answer_text: string | null }[] = [];

    if (questionIds.length > 0) {
      const { data: answers, error: answersError } = await supabase
        .from("answers")
        .select("id, question_id, answer_text")
        .in("question_id", questionIds);

      if (answersError) {
        return Response.json(
          { error: "Failed to load answers", details: answersError },
          { status: 500, headers: corsHeaders }
        );
      }

      answerList = answers || [];
    }

    const questionMap = new Map(
      questionList.map((q: { id: string; question_number?: number; question?: string }) => [q.id, q])
    );

    const itemsToEvaluate = answerList
      .filter(
        (a) =>
          a.answer_text &&
          a.answer_text.trim().length > 0 &&
          a.answer_text.trim() !== "No speech captured."
      )
      .map((a) => {
        const q = questionMap.get(a.question_id);
        return {
          answerId: a.id,
          questionNumber: q?.question_number ?? null,
          questionText: q?.question ?? "",
          answerText: a.answer_text!.trim(),
        };
      });

    const validScores: number[] = [];

    // 4. Grade answers with Gemini
    if (itemsToEvaluate.length > 0) {
      const prompt = `
Evaluate each answer for a ${resolvedDifficulty} ${resolvedRole} (${resolvedType}) interview on a 0.0 to 10.0 scale.
Return valid JSON matching: { "evaluations": [ { "answerId": "...", "score": 7.5, "feedback": "1-2 concise constructive sentences." } ] }.

Answers to evaluate:
${JSON.stringify(itemsToEvaluate, null, 2)}
`;

      const geminiRes = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": GEMINI_API_KEY,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json" },
          }),
        }
      );

      const geminiData = await geminiRes.json();

      if (!geminiRes.ok) {
        return Response.json(
          { error: "Gemini API error", details: geminiData },
          { status: geminiRes.status, headers: corsHeaders }
        );
      }

      const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;

      if (rawText) {
        const parsed = JSON.parse(rawText);
        const evaluations = Array.isArray(parsed?.evaluations) ? parsed.evaluations : [];

        for (const item of evaluations) {
          const score = roundToOneDecimal(Math.min(10, Math.max(0, Number(item.score))));
          if (!Number.isNaN(score)) {
            validScores.push(score);
            await supabase
              .from("answers")
              .update({
                score,
                feedback: String(item.feedback || "").trim(),
              })
              .eq("id", item.answerId);
          }
        }
      }
    }

    // 5. Finalize interview
    const nextStatus = isEarlyExit ? "incomplete" : "completed";
    const interviewScore =
      !isEarlyExit && validScores.length > 0
        ? roundToOneDecimal(validScores.reduce((a, b) => a + b, 0) / validScores.length)
        : null;

    const updatePayload: {
      status: string;
      score: number | null;
      duration?: number;
    } = {
      status: nextStatus,
      score: interviewScore,
    };

    if (!isEarlyExit && typeof durationMinutes === "number" && !Number.isNaN(durationMinutes)) {
      updatePayload.duration = durationMinutes;
    }

    const { error: finishError } = await supabase
      .from("interviews")
      .update(updatePayload)
      .eq("id", interviewId);

    if (finishError) {
      return Response.json(
        { error: "Failed to finalize interview", details: finishError },
        { status: 500, headers: corsHeaders }
      );
    }

    return Response.json(
      {
        interviewId,
        status: nextStatus,
        score: interviewScore,
        durationMinutes,
        evaluatedCount: validScores.length,
      },
      { headers: corsHeaders }
    );
  } catch (error) {
    console.error("Evaluate interview error:", error);
    return Response.json(
      { error: "Failed to evaluate interview" },
      { status: 500, headers: corsHeaders }
    );
  }
});