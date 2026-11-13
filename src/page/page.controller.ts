import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { z } from 'zod';
import {
  galleryImageSchema,
  galleryOrderSchema,
  gymPageSchema,
  gymPostListQuerySchema,
  gymPostSchema,
  staffPageProfileSchema,
  updateGymPostSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { uploadOptions } from '../files/storage.service';
import { BillingArea } from '../saas/saas.guard';
import { PageService } from './page.service';

/** "My gym page" editor: amenities, activities, links, colour, gallery, trainers, posts. */
@BillingArea('settings')
@Controller('page')
@RequirePermissions('page.manage')
export class PageController {
  constructor(private readonly page: PageService) {}

  @Get()
  get() {
    return this.page.get();
  }

  @Patch()
  update(@Body(new ZodPipe(gymPageSchema)) body: z.infer<typeof gymPageSchema>) {
    return this.page.update(body);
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

  @Delete('posts/:id/images/:name')
  removePostImage(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string) {
    return this.page.removePostImage(id, name);
  }
}
