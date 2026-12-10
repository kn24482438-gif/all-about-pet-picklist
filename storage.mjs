import {readFile} from 'node:fs/promises';
export async function connectStorage() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must point to the separate Picklist PostgreSQL database');
  const {Pool,types}=await import('pg');
  types.setTypeParser(20, x=>Number(x));
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:5,connectionTimeoutMillis:15000});
  await pool.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
  function translate(sql) {
    let i=0;
    const conflict=sql.startsWith('INSERT OR IGNORE');
    return sql.replace(/^INSERT OR IGNORE INTO/,'INSERT INTO')
      .replace(/\bwindow\b/g,'"window"')
      .replace(/\?/g,()=>'$'+(++i))+(conflict?' ON CONFLICT DO NOTHING':'');
  }
  function prepare(sql,args=[]) {
    const exec = (db=pool,override=sql)=> db.query(translate(override),args);
    return {bind:(...v)=>prepare(sql,v),
      first:async()=>(await exec()).rows[0]??null,
      all:async()=>({results:(await exec()).rows}),
      run:async()=>({meta:{changes:(await exec()).rowCount}}),
      _sql:sql,_exec:exec};
  }
  const DB={prepare,async batch(statements){
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const results=[];
      for(const s of statements) {
        if(s._sql.includes('WHERE changes()=1')){
          if(results.at(-1)?.meta.changes!==1){results.push({meta:{changes:0}});continue;}
          const changed=await s._exec(client,s._sql.replace(' WHERE changes()=1',''));
          results.push({meta:{changes:changed.rowCount}});
        }else results.push({meta:{changes:(await s._exec(client)).rowCount}});
      }
      await client.query('COMMIT');return results;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }};
  const BUCKET={async put(key,value){
    const data=Buffer.from(value);
    await pool.query('INSERT INTO picklist_files(key,data) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET data=excluded.data',[key,data]);
  },async get(key){
    const row=(await pool.query('SELECT data FROM picklist_files WHERE key=$1',[key])).rows[0];
    if(!row)return null;
    return {body:row.data,json:async()=>JSON.parse(row.data.toString('utf8'))};
  },async delete(keys){await pool.query('DELETE FROM picklist_files WHERE key = ANY($1::text[])',[keys]);}};
  return {DB,BUCKET};
}
