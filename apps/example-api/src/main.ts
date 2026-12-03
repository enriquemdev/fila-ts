import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';

const port = Number(process.env.PORT ?? 4000);
const app = configureApp(await NestFactory.create(AppModule));
await app.listen(port);
Logger.log(`API listening on http://localhost:${port}/api`, 'Bootstrap');
