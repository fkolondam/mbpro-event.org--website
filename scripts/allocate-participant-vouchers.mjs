// Explicit operator-only SQL generator. Does not connect to any database.
// Usage: node scripts/allocate-participant-vouchers.mjs <start> <count> > reviewed.sql
const [startArg,countArg,...extra]=process.argv.slice(2);
const start=Number(startArg),count=Number(countArg);
if(extra.length||!/^\d+$/.test(startArg??'')||!/^\d+$/.test(countArg??'')||!Number.isSafeInteger(start)||!Number.isSafeInteger(count)||start<1||count<1||start+count-1>99999){
 console.error('Specify start and count (range 1–99999). No database changes performed.');process.exit(1);
}
// Explicit 100-row batches to avoid recursive/large statements; existing QR rows remain immutable.
for(let n=start;n<start+count;n+=100){
 const values=Array.from({length:Math.min(100,start+count-n)},(_,i)=>"('FSP-V-P-A"+String(n+i).padStart(5,'0')+"')").join(',');
 console.log('INSERT OR IGNORE INTO participant_batch_vouchers(voucher_number) VALUES '+values+';');
}
