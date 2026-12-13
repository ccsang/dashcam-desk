import {parseSemanticEvidence} from './semantic-evidence.ts';
/** Only complete final output can become an editable suggestion. */
export function parseGeminiResponse(payload:unknown,phenomena:readonly string[],frameCount:number) {
 const value=payload as {promptFeedback?:{blockReason?:string};candidates?:Array<{finishReason?:string;content?:{parts?:Array<{text?:string;thought?:boolean}>}}> }|null;
 if(value?.promptFeedback?.blockReason)throw new Error('AI未返回可用结果，请人工复核。');
 const candidate=value?.candidates?.[0];
 if(candidate?.finishReason!=='STOP')throw new Error('AI结果未完整生成，请重试或人工复核。');
 const text=candidate.content?.parts?.filter(part=>part.thought!==true&&typeof part.text==='string').map(part=>part.text).join('');
 if(!text)throw new Error('AI未返回最终文本。');
 let parsed:unknown;
 try{parsed=JSON.parse(text);}catch{throw new Error('AI结果格式无效。');}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('AI结果格式无效。');
 const result=parsed as Record<string,unknown>;
 if(typeof result.phenomenonId!=='string'||!phenomena.includes(result.phenomenonId)||typeof result.confidence!=='number'||!Number.isFinite(result.confidence)||result.confidence<0||result.confidence>1||typeof result.explanation!=='string')throw new Error('AI结果包含无效现象或置信度。');
 return {phenomenonId:result.phenomenonId,confidence:result.confidence,explanation:result.explanation.slice(0,4000),evidence:parseSemanticEvidence(result.evidence,frameCount)};
}
