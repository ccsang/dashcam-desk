import type { DatabaseSync } from 'node:sqlite';

export interface UsageWindow {
  from: string;
  until: string;
}

export function readBusinessBaseline(db: DatabaseSync, window: UsageWindow) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  const exists = (name:string) => Boolean(table.get(name));
  const run = (sql:string) => db.prepare(sql).all({...window});
  const inWindow = (field:string) => `julianday(${field})>=julianday($from) AND julianday(${field})<julianday($until)`;
  const imports = exists('import_batch_items') ? run(`
    SELECT count(DISTINCT batch_id) AS batches, count(*) AS photos,
      coalesce(sum(is_new),0) AS newCases FROM import_batch_items WHERE ${inWindow('created_at')}
  `)[0] : null;
  const exports = exists('event_reviews') ? run(`
    SELECT count(*) AS versions, count(DISTINCT event_id) AS cases,
      coalesce(sum(CASE WHEN julianday(json_extract(export.value,'$.qualityReview.confirmedAt')) < julianday($until)
        THEN 1 ELSE 0 END),0) AS qualityReviewed
    FROM event_reviews, json_each(exports_json) export
    WHERE ${inWindow("json_extract(export.value,'$.exportedAt')")}
  `)[0] : null;
  const commands = exists('case_commands') ? run(`
    SELECT command,count(*) AS actions,count(DISTINCT case_id) AS cases
    FROM case_commands WHERE ${inWindow('created_at')} GROUP BY command ORDER BY actions DESC
  `).map(row=>({command:String(row.command),actions:Number(row.actions),cases:Number(row.cases)})) : null;
  const submissions = exists('submission_records') ? run(`
    SELECT count(*) AS records,count(DISTINCT case_id) AS cases FROM submission_records
    WHERE ${inWindow('submitted_at')}
  `)[0] : null;
  const attachments = exists('submission_attachments') && exists('submission_records') ? run(`
    SELECT count(*) AS records,count(DISTINCT records.case_id) AS cases,
      coalesce(sum(attachments.kind='submission_screenshot'),0) AS screenshots
    FROM submission_attachments attachments JOIN submission_records records USING(submission_id)
    WHERE ${inWindow('attachments.created_at')}
  `)[0] : null;
  const platform = exists('platform_result_history') ? run(`
    WITH latest AS (
      SELECT result,ROW_NUMBER() OVER(PARTITION BY case_id ORDER BY julianday(created_at) DESC,id DESC) AS rank
      FROM platform_result_history WHERE ${inWindow('created_at')}
    ) SELECT result,count(*) AS cases FROM latest WHERE rank=1 GROUP BY result
  `).map(row=>({result:String(row.result),cases:Number(row.cases)})) : null;
  const jobs = exists('automatic_submission_jobs') ? run(`
    SELECT json_extract(document,'$.action') AS action,json_extract(document,'$.state') AS state,
      CASE WHEN json_extract(document,'$.schedule') IS NOT NULL THEN 'scheduled'
           ELSE coalesce(json_extract(document,'$.usageTrigger'),'unknown') END AS trigger,
      count(*) AS jobs,count(DISTINCT json_extract(document,'$.caseId')) AS cases
    FROM automatic_submission_jobs WHERE json_valid(document) AND ${inWindow("json_extract(document,'$.createdAt')")}
    GROUP BY 1,2,3 ORDER BY 1,2,3
  `).map(row=>({action:String(row.action),state:String(row.state),trigger:String(row.trigger),jobs:Number(row.jobs),cases:Number(row.cases)})) : null;
  const archives = exists('manual_archive_jobs') ? run(`
    SELECT json_extract(document,'$.archive.state') AS state,count(*) AS jobs
    FROM manual_archive_jobs WHERE json_valid(document) AND ${inWindow("json_extract(document,'$.createdAt')")}
    GROUP BY 1 ORDER BY 1
  `).map(row=>({state:String(row.state),jobs:Number(row.jobs)})) : null;
  return {
    imports:imports?{batches:Number(imports.batches),photos:Number(imports.photos),newCases:Number(imports.newCases)}:null,
    exports:exports?{versions:Number(exports.versions),cases:Number(exports.cases),qualityReviewed:Number(exports.qualityReviewed)}:null,
    submissions:submissions?{records:Number(submissions.records),cases:Number(submissions.cases)}:null,
    attachments:attachments?{records:Number(attachments.records),cases:Number(attachments.cases),screenshots:Number(attachments.screenshots)}:null,
    platform,commands,jobs,archives,
  };
}

export function businessBaselineMarkdown(data: ReturnType<typeof readBusinessBaseline>) {
  const {imports,exports,submissions,attachments,platform,commands,jobs,archives}=data;
  const rows = [
    '| 业务记录 | 数量 |',
    '| --- | ---: |',
    `| 已登记导入批次 / 照片 / 新案 | ${imports?`${imports.batches} / ${imports.photos} / ${imports.newCases}`:'无数据表'} |`,
    `| 导出版本 / 案件 | ${exports?`${exports.versions} / ${exports.cases}`:'无数据表'} |`,
    `| 其中截至期末有人工质量记录的导出版本 | ${exports?.qualityReviewed??'无数据表'} |`,
    `| 有提交时间的记录 / 案件 | ${submissions?`${submissions.records} / ${submissions.cases}`:'无数据表'} |`,
    `| 凭证附件 / 案件（其中截图） | ${attachments?`${attachments.records} / ${attachments.cases}（${attachments.screenshots}）`:'无数据表'} |`,
    `| 同期观察到的审核结果（每案最近一条） | ${platform?.map(row=>`${row.result} ${row.cases}`).join('、') || (platform?'0':'无数据表')} |`,
    `| 案件命令次数 | ${commands?.map(row=>`${row.command} ${row.actions}`).join('、') || (commands?'0':'无数据表')} |`,
    `| 同期创建的提交与同步任务（读库时状态） | ${jobs?.map(row=>`${row.action}/${row.trigger}/${row.state} ${row.jobs}`).join('、') || (jobs?'0':'无数据表')} |`,
    `| 同期创建的手动归档任务（读库时状态） | ${archives?.map(row=>`${row.state} ${row.jobs}`).join('、') || (archives?'0':'无数据表')} |`,
  ];
  return ['## 本地数据库核对', '', ...rows,'',
    '业务记录来自本地数据库各表的业务时间。提交任务按创建时间入选并展示读库时状态，供前端日志覆盖核对。'].join('\n');
}
