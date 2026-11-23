import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';
import {
  galleryImageSchema,
  galleryOrderSchema,
  gymPageSchema,
  gymPostListQuerySchema,
  gymPostSchema,
  pageSlugSchema,
  staffPageProfileSchema,
  updateGymPostSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { uploadOptions } from '../files/storage.service';
import { BillingArea } from '../saas/saas.guard';
import { PageService } from './page.service';
import { ListingsService } from '../listings/listings.service';

/** "My gym page" editor: amenities, activities, links, colour, gallery, trainers, posts. */
@BillingArea('settings')
@Controller('page')
@RequirePermissions('page.manage')
export class PageController {
  constructor(
    private readonly page: PageService,
    private readonly listings: ListingsService,
  ) {}

  @Get()
  get() {
    return this.page.get();
  }

  /** "Ask GymPin to review again" after a rejection (listing must be on). Turning listing on in settings asks too. */
  @Post('listing/resubmit')
  @HttpCode(200)
  async resubmitListing() {
    await this.listings.resubmit();
    return this.page.get();
  }

  @Patch()
  update(@Body(new ZodPipe(gymPageSchema)) body: z.infer<typeof gymPageSchema>) {
    return this.page.update(body);
  }

  /** Is this page address free? (?slug=) */
  @Get('slug/check')
  checkSlug(@Query('slug') slug = '') {
    return this.page.checkSlug(String(slug).slice(0, 80));
  }

  /** Change the page address; the old one keeps working. */
  @Put('slug')
  setSlug(@Body(new ZodPipe(pageSlugSchema)) body: z.infer<typeof pageSlugSchema>) {
    return this.page.setSlug(body.slug);
  }

  /** QR code (PNG, 1024 px) opening the public page. */
  @Get('qr.png')
  async qr(@Res({ passthrough: true }) res: Response) {
    const { png, filename } = await this.page.qr();
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    return new StreamableFile(png);
  }

  /** multipart: file (+ optional caption field). Up to 24 photos. */
  @Post('gallery')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  addImage(@UploadedFile() file: Express.Multer.File, @Body('caption') caption?: string) {
    return this.page.addImage(file, caption);
  }

  @Put('gallery/order')
  orderImages(@Body(new ZodPipe(galleryOrderSchema)) body: z.infer<typeof galleryOrderSchema>) {
    return this.page.orderImages(body);
  }

  @Patch('gallery/:id')
  updateImage(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(galleryImageSchema)) body: z.infer<typeof galleryImageSchema>) {
    return this.page.updateImage(id, body);
  }

  @Delete('gallery/:id')
  removeImage(@Param('id', ParseUUIDPipe) id: string) {
    return this.page.removeImage(id);
  }

  @Patch('trainers/:staffId')
  updateTrainer(@Param('staffId', ParseUUIDPipe) staffId: string, @Body(new ZodPipe(staffPageProfileSchema)) body: z.infer<typeof staffPageProfileSchema>) {
    return this.page.updateTrainer(staffId, body);
  }

  @Post('trainers/:staffId/photo')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  trainerPhoto(@Param('staffId', ParseUUIDPipe) staffId: string, @UploadedFile() file: Express.Multer.File) {
    return this.page.trainerPhoto(staffId, file);
  }

  @Delete('trainers/:staffId/photo')
  removeTrainerPhoto(@Param('staffId', ParseUUIDPipe) staffId: string) {
    return this.page.removeTrainerPhoto(staffId);
  }

  @Get('posts')
  posts(@Query(new ZodPipe(gymPostListQuerySchema)) q: z.infer<typeof gymPostListQuerySchema>) {
    return this.page.listPosts(q);
  }

  @Post('posts')
  createPost(@Body(new ZodPipe(gymPostSchema)) body: z.infer<typeof gymPostSchema>) {
    return this.page.createPost(body);
  }

  @Get('posts/:id')
  getPost(@Param('id', ParseUUIDPipe) id: string) {
    return this.page.getPost(id);
  }

  @Patch('posts/:id')
  updatePost(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateGymPostSchema)) body: z.infer<typeof updateGymPostSchema>) {
    return this.page.updatePost(id, body);
  }

  @Delete('posts/:id')
  @HttpCode(200)
  deletePost(@Param('id', ParseUUIDPipe) id: string) {
    return this.page.deletePost(id);
  }

  /** multipart: file. Up to 4 per post. */
  @Post('posts/:id/images')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  addPostImage(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.page.addPostImage(id, file);
  }

  /** multipart: file. A photo for inside the content: put <img data-image="{name}"> in it. */
  @Post('posts/:id/inline-images')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  addInlineImage(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.page.addInlineImage(id, file);
  }

  /** multipart: file. The article's cover photo (replaces the old one). */
  @Post('posts/:id/cover')
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  setPostCover(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.page.setPostCover(id, file);
  }

  @Delete('posts/:id/cover')
  removePostCover(@Param('id', ParseUUIDPipe) id: string) {
    return this.page.removePostCover(id);
  }

  @Delete('posts/:id/images/:name')
  removePostImage(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string) {
    return this.page.removePostImage(id, name);
  }
}
