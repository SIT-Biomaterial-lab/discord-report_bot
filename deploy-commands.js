'use strict';

const { REST, Routes, SlashCommandBuilder } = require('discord.js');
const { requireEnv } = require('./config');

const commands = [
  new SlashCommandBuilder()
    .setName('report')
    .setDescription('Gセミ/報告会用のテンプレートを生成します')
    .addStringOption((option) =>
      option
        .setName('type')
        .setDescription('種別')
        .setRequired(true)
        .addChoices(
          { name: 'Gセミ', value: 'Gセミ' },
          { name: '報告会', value: '報告会' },
        ),
    )
    .addAttachmentOption((option) =>
      option
        .setName('pdf')
        .setDescription('報告書PDF(指定するとタイトル/氏名/報告内容/結言を自動抽出)')
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('title')
        .setDescription('タイトル(PDF指定時は上書き)')
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('name')
        .setDescription('発表者名(省略時はPDFから抽出 → あなたの表示名)')
        .setRequired(false),
    )
    .toJSON(),
];

async function deploy() {
  const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = requireEnv('DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID');
  const rest = new REST().setToken(DISCORD_TOKEN);
  console.log('スラッシュコマンドを登録中...');
  // サーバー限定登録（既存仕様）。
  await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
  console.log('登録完了! Discordで /report を試してみてください。');
}

if (require.main === module) {
  deploy().catch((error) => {
    console.error('コマンド登録失敗:', error);
    process.exitCode = 1;
  });
}
