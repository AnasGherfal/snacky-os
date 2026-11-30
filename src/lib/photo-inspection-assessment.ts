/** Ground-truth assessment comes from a person inspecting the actual photograph
 * or physical selection, never from agreement with XY or model confidence. */
export type PhotoAssessment="correct"|"incorrect"|"missed"|"not_visible";
export function summarizePhotoAssessment(rows:readonly {slotCode:string;detectedProductId:string|null;confidence:string|null;status:string}[],assessment:Readonly<Record<string,PhotoAssessment|undefined>>){
 let correct=0,incorrect=0,missed=0,notVisible=0,highCorrect=0,highIncorrect=0;
 for(const row of rows){
  const verdict=assessment[row.slotCode];
  if(verdict==="correct"&&row.detectedProductId){correct++;if(row.confidence==="high")highCorrect++;}
  else if(verdict==="incorrect"&&row.detectedProductId){incorrect++;if(row.confidence==="high")highIncorrect++;}
  else if(verdict==="missed"&&!row.detectedProductId)missed++;
  else if(verdict==="not_visible")notVisible++;
 }
 const identifiable=correct+incorrect+missed,highTotal=highCorrect+highIncorrect,reviewed=identifiable+notVisible;
 return {correct,incorrect,missed,notVisible,reviewed,total:rows.length,exactRecognitionRate:identifiable?correct/identifiable:null,highConfidencePrecision:highTotal?highCorrect/highTotal:null,highConfidenceReviewed:highTotal};
}
