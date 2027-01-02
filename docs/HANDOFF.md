# webchordus · Контекст разработки

7–9 завершены локально. 10A и 10B приняты. [10C · Стенд Chord](PLAN-10.md#10c--стенд-chord) ждёт повторной проверки на iPad через Pages /?chord-lab. Chords на устройстве снова звучит чисто. Проверить обе модели Padboard после ограничения огибающей Retrigger, особенно четыре трезвучия на 1/64. START активирует общий выход, Mute плавно глушит его независимо от MIDI. В стенде Local по умолчанию выключен, A/B загружаются при входе в партитуру. Local использует отдельный временный банк на 16 голосов и освобождает его при отключении. 10D не начат. [README](../README.md) · [Планы](../ROADMAP.md) · [История](../CHANGELOG.md) · [Дизайн](DESIGN-GUIDELINES.md).

## Архитектура

- index.html и src/main.ts управляют запуском, ориентацией, полноэкранным режимом и возвратом. src/harmonic-grid.ts использует один цикл 60/30 Гц. START освобождает графику. Координаты Orbital Jog считаются относительно неподвижной афиши.
- src/instrument-ui.ts связывает окна, транспорт, MIDI и звук. src/instrument.ts хранит гармонию и голоса. src/performance-ui.ts обслуживает Chords и Harp. src/arpeggiator.ts и src/euclidean-pulse.ts планируют атаки.
- src/padboard.ts отвечает за ввод и раскладку, src/web-pads.ts за MIDI и Retrigger. 4×4 показывает первые 16 нот базы. Высоты фиксируются при атаке. При общей ноте учитывать всех владельцев, перед повтором сначала отпускать голоса. src/attack-feedback.ts обновляет один слой на кнопку после отправки события.
- src/midi.ts и src/midi-panel.ts отвечают за маршруты и диагностику. Встроенный звук собирается из audio/ через scripts/build-audio.mjs. max/ содержит отдельный сетевой маршрут Live. lab/ собирается отдельно.

## Проверка и ограничения

Node по .nvmrc, npm ci, npm test, npm run build:pages, npm run build:lab, npm run test:instrument и npm run test:lab. Браузерам Playwright нужны Chromium и WebKit. Pages публикует dist с устройством Max в downloads. Сборка не означает публикацию.

Приоритет у iPad. Safari для встроенного звука, Web MIDI Browser для внешнего MIDI. Android официально не поддерживается. Нужен [контрольный прогон](PLATFORM-TESTS.md) с физическими устройствами. Эмуляция не измеряет аппаратную задержку. [Маршруты и диагностика](USB-MIDI.md).

Архив VST3 хранится в локальной ветке archive/vst3 и ~/Documents/webchordus-archives/vst3-60f3dc4/ вместе с RESTORE.md. Не удалять. [План 07](archive/PLAN-07.md) содержит контрольную сумму. В [плане 09](archive/PLAN-09.md) сохранены MIDI-карта, замеры и перечень видео. Исторические указания в archive/ не являются текущими задачами.
