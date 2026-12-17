'use strict';

const { Client, GatewayIntentBits, Events, ChannelType } = require('discord.js');
const { getBotConfig } = require('./config');
const { readAttachmentPdf } = require('./pdf-reader');
const { emptyReport, extractReportFields, cleanName, buildTemplate } = require('./report-parser');
const {
  getTodayJST, splitMessage, replyInteraction, sendTemplate, fetchForumThreads,
} = require('./discord-utils');
const { analyzeAttachment, planDelivery } = require('./report-service');

const ALLOWED_MENTIONS = { parse: [], repliedUser: false };

async function handleReportCommand(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'report') return;
  await interaction.deferReply();

  const pdfAttachment = interaction.options.getAttachment('pdf');
  let extracted = emptyReport();
  let warnings = [];
  if (pdfAttachment) {
    try {
      const parsed = await readAttachmentPdf(pdfAttachment);
      extracted = extractReportFields(parsed.text);
      warnings = [...parsed.warnings];
      if (!extracted.date) warnings.push('PDFから有効な日付を検出できませんでした。');
      if (!extracted.reportContent) warnings.push('報告内容を抽出できませんでした。');
      if (!extracted.conclusion) warnings.push('結言を抽出できませんでした。');
    } catch (error) {
      console.error('PDF解析エラー:', error);
      await interaction.editReply('PDFの読み込みに失敗しました。PDFを確認するか、手入力で実行し直してください。');
      return;
    }
  }

  const template = buildTemplate({
    // 従来仕様: 手動コマンドの日付は日本時間の実行日。
    dateStr: getTodayJST(),
    type: interaction.options.getString('type', true),
    name: interaction.options.getString('name') || cleanName(extracted.name) ||
      interaction.member?.displayName || interaction.user.username,
    title: interaction.options.getString('title') ?? extracted.title,
    reportContent: extracted.reportContent,
    conclusion: extracted.conclusion,
  });

  await replyInteraction(interaction, template);
  if (warnings.length) {
    await interaction.followUp({ content: `⚠️ ${warnings.join('\n⚠️ ')}` });
  }
}

async function notify(message, text) {
  for (const content of splitMessage(text)) await message.reply({ content });
}

async function handleReportMessage(message, config) {
  if (message.author.bot || !config.reportChannelId || message.channelId !== config.reportChannelId) return;
  const attachments = [...message.attachments.values()].filter((a) => /\.pdf$/i.test(a.name || ''));
  if (!attachments.length) return;

  if (!config.minutesForumId) {
    return notify(message, '⚠️ MINUTES_FORUM_ID が設定されていません。');
  }
  const forum = await message.client.channels.fetch(config.minutesForumId);
  if (forum?.type !== ChannelType.GuildForum) {
    return notify(message, '⚠️ MINUTES_FORUM_ID がフォーラムチャンネルを指していません。');
  }

  const reports = [];
  for (const attachment of attachments) {
    reports.push(await analyzeAttachment(attachment, message.author.username));
  }
  const threads = await fetchForumThreads(forum);
  const plans = planDelivery(reports, threads);
  const forwarded = new Set();

  for (const plan of plans) {
    const fileName = plan.attachment.name || 'PDF';
    const warningNote = plan.warnings.length ? `\n⚠️ ${plan.warnings.join('\n⚠️ ')}` : '';
    if (!plan.thread || plan.thread.locked) {
      await notify(message, `⚠️ ${fileName}: ${plan.reason || '投稿先が無効です'}。利用可能なERRORスレッドもなく、手動対応が必要です。${warningNote}`);
      continue;
    }

    let stage = '転送';
    try {
      if (!forwarded.has(plan.thread.id)) {
        if (plan.thread.archived) await plan.thread.setArchived(false);
        await message.forward(plan.thread);
        forwarded.add(plan.thread.id);
      }
      stage = 'テンプレート投稿';
      await sendTemplate(plan.thread, plan.template);

      const result = plan.reason
        ? `⚠️ ${fileName}: ${plan.reason}。ERRORスレッドへ投稿しました: <#${plan.thread.id}>\n手動で確認・振り分けをお願いします。`
        : `✅ ${fileName}: ${plan.name}さんの議事録スレッドに追加しました: <#${plan.thread.id}>`;
      stage = '完了通知';
      await notify(message, result + warningNote);
    } catch (error) {
      console.error(`議事録反映エラー（${stage}）:`, error);
      const partial = forwarded.has(plan.thread.id) ? 'PDFの転送は済んでいます。' : '';
      await notify(message, `⚠️ ${fileName}: ${stage}に失敗しました。${partial}議事録を確認して手動で対応してください。`);
    }
  }
}

function createBot(config) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    allowedMentions: ALLOWED_MENTIONS,
  });

  client.once(Events.ClientReady, (ready) => console.log(`ログイン完了: ${ready.user.tag}`));
  client.on(Events.Error, (error) => console.error('Discordクライアントエラー:', error));

  client.on(Events.InteractionCreate, (interaction) => {
    handleReportCommand(interaction).catch(async (error) => {
      console.error('スラッシュコマンドエラー:', error);
      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply('⚠️ 処理に失敗しました。ログを確認してください。');
        } else if (interaction.isRepliable()) {
          await interaction.reply('⚠️ 処理に失敗しました。');
        }
      } catch (replyError) { console.error('通知に失敗:', replyError); }
    });
  });

  // 自動投稿は順番に処理し、複数PDFのテンプレートが混在するのを防ぐ。
  let queue = Promise.resolve();
  client.on(Events.MessageCreate, (message) => {
    if (message.author.bot || message.channelId !== config.reportChannelId) return;
    queue = queue.then(() => handleReportMessage(message, config)).catch(async (error) => {
      console.error('PDF自動反映エラー:', error);
      try { await notify(message, '⚠️ PDFの自動反映に失敗しました。議事録を確認して手動で対応してください。'); }
      catch (replyError) { console.error('通知に失敗:', replyError); }
    });
  });

  return client;
}

async function main() {
  const config = getBotConfig();
  if (!config.reportChannelId || !config.minutesForumId) {
    console.warn('REPORT_CHANNEL_ID / MINUTES_FORUM_ID を設定するまで自動反映機能は利用できません。');
  }
  const client = createBot(config);
  await client.login(config.token);
  const shutdown = () => client.destroy();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((error) => {
    console.error('起動失敗:', error);
    process.exitCode = 1;
  });
}

module.exports = { createBot, handleReportCommand, handleReportMessage };
