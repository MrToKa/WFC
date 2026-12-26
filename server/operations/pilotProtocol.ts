import type { progressPilot } from './progressPilot.js';

type Pilot = Awaited<ReturnType<typeof progressPilot>>;
const labels = {
  daily: 'Ден',
  weekly: 'Седмица',
  monthly: 'Месец',
  custom: 'През граница на месец',
};

export function pilotProtocol(result: Pilot) {
  const { periods, workbook } = result;
  const lines = [
    '# WFC · Контролен протокол за монтажния прогрес',
    '',
    result.kind === 'test'
      ? '**ИЗОЛИРАН ТЕСТ · Без разрешение за производствено включване**'
      : '**Пилот на обект · Очаква проверка от отговорник**',
    '',
    'Проект `' + result.projectId + '` · ' + result.timeZone + ' · ' + result.rulesVersion,
    '',
    'Генериран на ' + result.generatedAt + ' по регистър',
    '',
    '    ' + JSON.stringify(result.source),
    '',
    result.status === 'MATCH'
      ? '**Сверката съвпада за четирите периода.**'
      : '**Има отклонения за проверка.**',
    '',
    '## Физически операции',
    '',
    'Всеки ред от регистъра се проверява по идентификатор, таг, операция и ден. Прилагат се и дължина, изпълнител и точка според операцията. Периодите се застъпват и се проверяват поотделно.',
    '',
    '| Период | От | До | Регистър | WFC | Разлики по операции | Край спрямо Overview | Равнение | Четене и изчисление, ms |',
    '|---|---|---|---:|---:|---:|---|---|---:|',
    ...periods.map(
      (p) =>
        '| ' +
        [
          labels[p.period],
          p.from,
          p.to,
          p.manualCount,
          p.actualCount,
          p.differences.length,
          p.closingDifferences.length ? 'проверка' : 'съвпада',
          p.reconciled ? 'да' : 'не',
          p.readAndComputeMs,
        ].join(' | ') +
        ' |',
    ),
    '',
    '## Проверка на цялата седмица',
    '',
    '| Ден | Регистър | WFC |',
    '|---|---:|---:|',
    ...periods.flatMap(
      (p) => p.weekDays?.map((d) => '| ' + [d.day, d.manual, d.wfc].join(' | ') + ' |') ?? [],
    ),
    '',
    '## Извършена работа по показатели',
    '',
    '| Период | Изтеглени | Метри | FROM | TO | Двата края | Тестове | Монтирани членове | Готови единици | Физически точки | Наши точки | Готови процесни връзки |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...periods.map((p) => {
      const c = p.cables.totals.work,
        e = p.equipment.totals.work;
      return (
        '| ' +
        [
          labels[p.period],
          c.pulled,
          c.pulledMetres ?? '—',
          c.connectedFrom,
          c.connectedTo,
          c.bothEnds,
          c.tested,
          e.members,
          e.installation,
          e.physical,
          e.points,
          e.process,
        ].join(' | ') +
        ' |'
      );
    }),
    '',
    'Двата края и готовността на единиците са производни показатели. Нашите точки са част от физическите точки.',
    '',
    '## Покритие и отклонения',
    '',
  ];
  for (const p of periods) {
    const c = p.cables,
      e = p.equipment;
    lines.push(
      '**' +
        labels[p.period] +
        '** · За уточняване при кабелите ' +
        c.totals.issueCount +
        ', при оборудването ' +
        e.totals.closing.clarify.total +
        '.',
      '',
      'Версия `' + p.dataVersion + '`',
      '',
    );
    if (!c.coverage.opening)
      lines.push('Началният обхват на кабелите е с непотвърдена история.', '');
    if (!e.coverage.opening)
      lines.push('Историческото покритие на оборудването не е потвърдено.', '');
    if (p.physicalCount !== p.actualCount)
      lines.push('Обобщението и списъкът на физическите операции се разминават.', '');
    for (const diff of [...p.differences, ...p.closingDifferences]) {
      // An indented code block keeps tags and comments literal, including markup.
      lines.push(
        '    ' + JSON.stringify(diff),
        '',
        'Причина и решение _____________________________________',
        '',
      );
    }
  }
  lines.push(
    '## Измерване',
    '',
    'Месечният Excel е ' +
      workbook.bytes +
      ' байта. Записът отне ' +
      workbook.ms +
      ' ms. Максималната памет на процеса е ' +
      (result.peakProcessRssKiB / 1024).toFixed(1) +
      ' MiB.',
    '',
  );
  if (result.plans)
    lines.push(
      'Месечни заявки с EXPLAIN ANALYZE',
      '',
      '| Регистър | Редове | Време, ms | Блокове от кеш | Прочетени блокове | Записани временни блокове |',
      '|---|---:|---:|---:|---:|---:|',
      ...Object.entries(result.plans).map(
        ([domain, p]) =>
          '| ' +
          [
            domain === 'cables' ? 'Кабели' : 'Оборудване',
            p.rows,
            p.executionMs,
            p.blocksHit,
            p.blocksRead,
            p.tempBlocksWritten,
          ].join(' | ') +
          ' |',
      ),
      '',
    );
  lines.push(
    '## Проверка от отговорника на обекта',
    '',
    'Проверени периоди и бележки _____________________________________',
    '',
    'Решение ____________________  Име ____________________  Дата __________  Подпис __________',
    '',
  );
  return lines.join('\n');
}
