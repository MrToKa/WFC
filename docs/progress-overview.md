# P01 · Installation progress

От P06 новият изглед и експортът са активни само за проектите в `WFC_PROGRESS_PROJECTS`. Вижте [включване, пилотна сверка и връщане назад](progress-pilot.md).

В **Overview** общият календар **As of** управлява Cable progress и Equipment progress. **Today** избира текущия календарен ден в показаната зона. **Refresh overview** обновява всички секции със запазени филтри. Cable routing, Tray capacity, 3D network и последните промени винаги показват текущи данни.

При **Progress report** Admin и Engineer избират [кабели](progress-cable-report.md), [оборудване](progress-equipment-report.md) или [Both с експорт в Excel](progress-export.md). За назначени Basic и Technician е достъпен отчетът за оборудване. Началният ден е избраната дата от Overview.

## Часова зона

Преди пилота сверете зоната с отговорника на обекта и [проверката от P00](progress-baseline.md). API чете `WFC_PROGRESS_TIME_ZONES` при стартиране. Стойността е JSON обект с UUID на проекта и IANA зона. Пример за един тестов проект в Дания

```dotenv
WFC_PROGRESS_TIME_ZONES='{"00000000-0000-4000-8000-000000000001":"Europe/Copenhagen"}'
```

При Compose настройката е в `.env`, при локален API — в `server/.env`. За проекти без настройка се показва UTC. Невалиден UUID, JSON или зона прекъсва стартирането на API. Няма миграция. Датите на работа се четат като календарни дни. Съществуващата логика на Equipment за версиите по UTC се запазва.

## Проверка на тестов проект

1. За WBB1 от P00 изберете 26 май 2026 г. Кабелът участва в Pulled и Connected TO. Изберете **Connected FROM → Remaining** и филтъра **Only TO**. В реда се виждат 13 януари и 26 май. По-късните дати са скрити.
2. Изберете 2 юли. В **Both ends connected → Completed** WBB1 е един ред. В **Work remaining → Both ends without test** остава до 6 август. Отворете тага и се върнете с **Back to project**. Датата и филтрите се запазват.
3. В **By cable group** сравнете Electrical със сбора от MV и LV. Control, Instrument и Unclassified са отделни групи. Completed и Remaining без допълнителен филтър дават общия брой за групата. В **To clarify** проверете сигналите за отмяна и задържане. Те не изключват кабели.
4. За комплект TE + TT сравнете 29 и 30 април в Equipment progress. Проверете частичното изпълнение и разгъването на комплекта. При смяна на деня инженерните заявки не се повтарят.

От [P02](progress-scope.md) потвърденият обхват и MTO важат за избрания ден. Преди първата надеждна дата се виждат наличните записи с предупреждение и без исторически процент. В **Cable details → Reporting scope** може да се потвърди отмяна, задържане или повторно активиране. Изтритите кабели се показват като **Archived** за предходните дни, в които са участвали.

## Достъп и данни

`GET /api/projects/{projectId}/progress/overview?asOf=2026-05-26&metric=connectedFrom&state=remaining&filter=onlyTo&page=1` използва същия достъп за четене като Overview. Връща петте показателя, разбивката, филтрите и поисканата страница с до 25 кабела. Без избор на показател или филтър се връщат само броевете. Параметрите са в [общия договор](../shared/progressReport.ts). Equipment използва отделната заявка `/equipment/progress`. Двете секции могат да се презареждат независимо при грешка.
