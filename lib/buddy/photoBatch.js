const CHUNK_SIZE=8;
async function processPhotoChunks({photos,analyzeChunk,initialResults=[],onProgress=()=>{},chunkSize=CHUNK_SIZE}){
  const total=photos.length,chunks=[];for(let i=0;i<total;i+=chunkSize)chunks.push(photos.slice(i,i+chunkSize));
  if(!Array.isArray(initialResults)||initialResults.length>chunks.length)initialResults=[];
  const results=[...initialResults];const done=(chunk)=>Array.isArray(results[chunk])&&results[chunk].length===chunks[chunk].length;
  const completedBefore=chunks.reduce((n,_,i)=>n+(done(i)?chunks[i].length:0),0);let completed=completedBefore;
  onProgress({completed,total,chunkCount:chunks.length,phase:'analyzing'});
  for(let i=0;i<chunks.length;i++){
    if(done(i))continue;
    try{
      const response=await analyzeChunk(chunks[i].map((photo,j)=>({...photo,index:i*chunkSize+j})),i);
      if(!response?.ok||!Array.isArray(response.analyses)||response.analyses.length!==chunks[i].length)throw new Error(response?.error||'This image chunk did not return every photo.');
      results[i]=response.analyses;completed+=chunks[i].length;onProgress({completed,total,chunkCount:chunks.length,chunk:i,phase:'analyzing'});
    }catch(error){const failure=new Error(String(error?.message||error));failure.failedChunk=i;failure.chunkResults=results;failure.completed=completed;failure.total=total;failure.chunkCount=chunks.length;throw failure;}
  }
  return{analyses:results.flat(),chunkResults:results,completed,total,chunkCount:chunks.length};
}
module.exports={CHUNK_SIZE,processPhotoChunks};
