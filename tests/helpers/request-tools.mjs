// The tools a request offers the model. Pi 1.12 declares them to GPT models in
// additional_tools items at the head of the input, as Codex does; other models
// and direct calls keep the top-level list.
export const requestTools = body => [...(body?.tools ?? []),
  ...(Array.isArray(body?.input) ? body.input : []).filter(item => item?.type === 'additional_tools').flatMap(item => item.tools ?? [])];
// The system prompt: the developer message with text.
export const developerPrompt = body => String((body?.input ?? []).find(item => item?.role === 'developer' && item.content)?.content ?? '');
