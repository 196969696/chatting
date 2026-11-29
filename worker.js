export default {
  async fetch(request, env) {
    // 1. Define CORS headers so browsers allow your website to read the response
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*", // In production, replace "*" with "https://your-website.com"
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    // 2. Respond to browser preflight (OPTIONS) security checks
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    // 3. Block anything other than POST requests
    if (request.method !== "POST") {
      return new Response("Only POST allowed", { status: 405, headers: corsHeaders });
    }

    try {
      // 4. Parse incoming JSON and validate input
      const body = await request.json();
      const codeSnippet = body.code;

      if (!codeSnippet) {
        return new Response(JSON.stringify({ error: "Missing 'code' field in request body" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // 5. Call the official Google Gemini API endpoint using an active model
      const model = "gemini-3.5-flash-lite";
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const geminiResponse = await fetch(geminiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY, // Official Google API key header
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Respond accordingly in a pirate accent:\n\n${codeSnippet}`,
                },
              ],
            },
          ],
          generationConfig: {
            maxOutputTokens: 200,
          },
        }),
      });

      // 6. Forward Google's JSON response back to your frontend
      const result = await geminiResponse.json();
      return new Response(JSON.stringify(result), {
        status: geminiResponse.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } catch (error) {
      // 7. Catch malformed JSON or network failures cleanly
      return new Response(JSON.stringify({ error: "Invalid request or proxy error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  },
};
